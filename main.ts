import { mkdirSync, writeFileSync } from 'node:fs';
import { deflateSync } from 'node:zlib';
import assert from 'node:assert/strict';
import { join } from 'node:path';

// Original illustration, rasterized at 2x. No canvas, fonts, assets or packages.
const W = 1024, H = 1024, S = 2, N = W * S;
const pixels = new Uint8Array(N * N * 3);
const rgb = h => h.match(/[a-f\d]{2}/gi).map(v => parseInt(v, 16));
const mix = (a, b, t) => a.map((v, i) => v + (b[i] - v) * t);
const clamp = (v, lo = 0, hi = 1) => Math.max(lo, Math.min(hi, v));
const flat = h => { const c = rgb(h); return () => c; };
function gradient(a, b, y0, y1) {
  a = rgb(a); b = rgb(b);
  return (x, y) => mix(a, b, clamp((y - y0) / (y1 - y0)));
}
function radial(a, b, cx, cy, rx, ry) {
  a = rgb(a); b = rgb(b);
  return (x, y) => mix(a, b, clamp(Math.hypot((x - cx) / rx, (y - cy) / ry)));
}
function blend(x, y, c, alpha = 1) {
  const p = (y * N + x) * 3;
  for (let k = 0; k < 3; k++) pixels[p + k] = Math.round(pixels[p + k] * (1 - alpha) + c[k] * alpha);
}
function path(d) {
  const tokens = d.match(/[MLCQZ]|-?\d*\.?\d+/g);
  const points = []; let i = 0, x = 0, y = 0, start;
  while (i < tokens.length) {
    const op = tokens[i++];
    if (op === 'Z') { points.push(start); x = start[0]; y = start[1]; continue; }
    const count = { M: 2, L: 2, Q: 4, C: 6 }[op];
    assert(count, `Unsupported path command ${op}`);
    const a = tokens.slice(i, i + count).map(Number); i += count;
    if (op === 'M' || op === 'L') {
      x = a[0]; y = a[1]; points.push([x, y]); if (op === 'M') start = [x, y];
    } else {
      const ox = x, oy = y;
      const steps = 32;
      for (let j = 1; j <= steps; j++) {
        const t = j / steps, u = 1 - t;
        if (op === 'C') points.push([u*u*u*ox + 3*u*u*t*a[0] + 3*u*t*t*a[2] + t*t*t*a[4], u*u*u*oy + 3*u*u*t*a[1] + 3*u*t*t*a[3] + t*t*t*a[5]]);
        else points.push([u*u*ox + 2*u*t*a[0] + t*t*a[2], u*u*oy + 2*u*t*a[1] + t*t*a[3]]);
      }
      [x, y] = points[points.length - 1];
    }
  }
  return points;
}
function fill(points, paint, alpha = 1) {
  if (typeof paint === 'string') paint = flat(paint);
  const lo = Math.max(0, Math.floor(Math.min(...points.map(p => p[1])) * S));
  const hi = Math.min(N - 1, Math.ceil(Math.max(...points.map(p => p[1])) * S));
  for (let py = lo; py <= hi; py++) {
    const y = (py + .5) / S, hits = [];
    for (let j = 0, k = points.length - 1; j < points.length; k = j++) {
      const a = points[k], b = points[j];
      if ((a[1] > y) !== (b[1] > y)) hits.push(a[0] + (y - a[1]) * (b[0] - a[0]) / (b[1] - a[1]));
    }
    hits.sort((a, b) => a - b);
    for (let j = 0; j + 1 < hits.length; j += 2) {
      const left = Math.max(0, Math.ceil(hits[j] * S - .5));
      const right = Math.min(N - 1, Math.floor(hits[j + 1] * S - .5));
      for (let px = left; px <= right; px++) blend(px, py, paint((px + .5) / S, y), alpha);
    }
  }
}
function stroke(points, color, width = 4, alpha = 1) {
  const r = width * S / 2;
  const x0 = Math.max(0, Math.floor(Math.min(...points.map(p => p[0])) * S - r - 1));
  const y0 = Math.max(0, Math.floor(Math.min(...points.map(p => p[1])) * S - r - 1));
  const x1 = Math.min(N, Math.ceil(Math.max(...points.map(p => p[0])) * S + r + 1));
  const y1 = Math.min(N, Math.ceil(Math.max(...points.map(p => p[1])) * S + r + 1));
  const mw = x1 - x0, mask = new Uint8Array(mw * (y1 - y0));
  for (let k = 1; k < points.length; k++) {
    const ax = points[k-1][0]*S, ay = points[k-1][1]*S;
    const bx = points[k][0]*S, by = points[k][1]*S, dx = bx-ax, dy = by-ay, len = dx*dx+dy*dy;
    for (let y = Math.max(y0, Math.floor(Math.min(ay,by)-r)); y < Math.min(y1, Math.ceil(Math.max(ay,by)+r)); y++) {
      for (let x = Math.max(x0, Math.floor(Math.min(ax,bx)-r)); x < Math.min(x1, Math.ceil(Math.max(ax,bx)+r)); x++) {
        const t = len ? clamp(((x+.5-ax)*dx+(y+.5-ay)*dy)/len) : 0;
        if ((x+.5-ax-t*dx)**2+(y+.5-ay-t*dy)**2 <= r*r) mask[(y-y0)*mw+x-x0] = 1;
      }
    }
  }
  const c = rgb(color);
  for (let y = y0; y < y1; y++) for (let x = x0; x < x1; x++) if (mask[(y-y0)*mw+x-x0]) blend(x,y,c,alpha);
}
function shape(d, color, edge, width = 4) {
  const p = path(d); fill(p, color); if (edge) stroke(p, edge, width);
}
function line(d, color, width = 4, alpha = 1) { stroke(path(d),color,width,alpha); }
function ellipse(cx, cy, rx, ry, paint, edge, width = 4, alpha = 1) {
  const p = Array.from({length:129},(_,i) => { const a=i/128*Math.PI*2; return [cx+rx*Math.cos(a),cy+ry*Math.sin(a)]; });
  fill(p,paint,alpha); if (edge) stroke(p,edge,width,alpha);
}
function shadow(cx, cy, rx, ry, opacity) {
  const c = rgb('624632');
  for (let y = Math.max(0,Math.floor((cy-ry)*S)); y < Math.min(N,(cy+ry)*S); y++) {
    for (let x = Math.max(0,Math.floor((cx-rx)*S)); x < Math.min(N,(cx+rx)*S); x++) {
      const d=((x/S-cx)/rx)**2+((y/S-cy)/ry)**2;
      if (d<1) blend(x,y,c,opacity*(1-d)**2);
    }
  }
}
const ink = '674435';
// Quiet warm wall and sunrise. Empty wall immediately behind the face.
for (let y=0; y<N; y++) for (let x=0; x<N; x++) {
  let c=mix(rgb('fbf1d9'),rgb('e8b38f'),y/N);
  const glow=.36*Math.exp(-(((x/S-765)/420)**2+((y/S-235)/400)**2));
  c=mix(c,rgb('fff9de'),glow); blend(x,y,c);
}
shape('M 672 571 L 672 270 C 672 97 951 97 951 270 L 951 571 Z', 'dfb897');
shape('M 688 554 L 688 272 C 688 122 935 122 935 272 L 935 554 Z', gradient('f6e7c9','efb99b',150,550), 'c79e7a', 3);
ellipse(815,326,66,66,'fff1cd');
shape('M 690 481 Q 751 456 811 481 Q 881 455 934 480 L 934 554 L 690 554 Z','dcb1a0');
line('M 811 155 L 811 553 M 690 365 L 934 365','e4c4a0',12);
shape('M 661 553 L 960 553 L 960 574 L 661 574 Z',gradient('e5c59f','c29672',553,574));
// A modest pendant, away from the owl silhouette.
line('M 113 0 L 113 132','9c7b60',5);
shape('M 84 128 Q 114 111 142 130 L 169 183 Q 113 208 57 183 Z',gradient('6b9390','3c6a69',127,194),'607874',3);
ellipse(113,184,53,12,'ffeac0');
ellipse(113,189,24,8,'fff5d6');
for (const [x,y,r] of [[55,336,7],[93,607,11],[608,94,8],[987,652,8],[76,701,5]]) ellipse(x,y,r,r,'fff8e2',null,0,.42);
// Counter: broad, quiet planks with low-contrast grain.
shape('M 0 768 L 1024 768 L 1024 1024 L 0 1024 Z',gradient('dba777','b87b56',768,1024));
line('M 0 771 L 1024 771','f5d3a3',8);
line('M 0 950 Q 510 935 1024 954','a86d4b',3,.48);
line('M 30 989 C 260 970 375 1007 574 982 M 66 801 Q 188 788 267 805 M 798 979 Q 915 969 1008 984','f4cca0',2,.35);
shadow(387,854,230,45,.27); shadow(797,914,179,44,.27);
// Tiny feet, visible beneath the apron.
shape('M 292 824 Q 266 837 271 854 Q 302 868 330 852 L 336 829 Z',gradient('e9ac58','c17a37',824,861),ink,4);
shape('M 421 829 Q 417 854 440 858 Q 465 867 485 849 Q 482 836 457 829 Z',gradient('e9ac58','c17a37',824,861),ink,4);
line('M 292 844 L 289 854 M 310 844 L 309 857 M 443 846 L 444 857 M 461 843 L 465 852','9b6235',3);
// Chubby body with softly shaded warm feathers.
shape('M 248 540 C 170 612 175 748 238 808 C 293 863 470 868 530 806 C 584 748 575 627 513 553 Z',radial('d2a16a','98613f',329,626,240,255),ink,5);
shape('M 311 569 C 251 630 249 742 289 796 C 324 841 433 836 477 789 C 520 738 491 621 443 578 Z',gradient('efdab1','d9b687',580,836));
// Apron straps, bib, skirt and one pocket.
line('M 282 557 Q 274 620 302 666 M 472 562 Q 484 618 454 664','efe0bc',20);
line('M 280 557 Q 276 621 303 660 M 474 565 Q 481 619 453 660','b39e77',2);
shape('M 293 642 Q 375 666 463 640 L 507 805 Q 405 853 257 808 Z',gradient('729c90','3e746d',642,837),'3d645c',4);
line('M 292 656 Q 376 679 465 655','c5d3ae',3);
line('M 283 691 Q 279 751 270 792 M 479 749 L 489 798','89afa0',3);
shape('M 331 728 Q 379 738 428 725 L 425 779 Q 385 814 338 782 Z',gradient('8aafa0','619083',728,799),'3f6e64',3);
line('M 340 740 Q 382 750 418 737','ced7b6',2);
// Little individual stitches, rather than a second distracting decoration.
for (let x=346; x<416; x+=10) line(`M ${x} 779 L ${x+3} 782`,'b8c6a7',1.5);
shape('M 381 774 C 351 756 368 745 380 757 C 392 742 409 757 381 774 Z','f0d6b0');
// Resting wing, with just three feather marks.
shape('M 225 597 C 176 598 174 677 205 715 C 218 736 250 733 269 708 C 282 684 263 635 249 617 Z',gradient('b88651','92613f',600,727),ink,4);
line('M 211 679 Q 219 695 239 699 M 213 700 Q 224 714 237 711','d0a06b',4);
// Owl's round, subtly ruffled silhouette, including unequal bed-head tufts.
shape('M 188 299 C 182 269 187 239 174 217 Q 216 220 237 248 Q 229 206 215 191 Q 271 192 295 229 C 349 204 429 210 473 235 Q 489 212 485 193 Q 518 206 523 246 Q 553 230 566 231 L 550 280 C 611 343 615 444 572 514 Q 582 536 576 552 L 555 544 C 509 608 258 619 207 552 L 185 557 L 193 530 C 139 463 141 365 188 299 Z',radial('cca06a','9b6544',312,317,310,330),ink,5);
// Feather crown highlights, broad enough to survive thumbnail reduction.
line('M 189 230 Q 218 247 228 277 M 236 212 Q 264 231 272 253 M 493 213 Q 506 233 506 257','e0b47a',7);
line('M 302 243 Q 309 258 319 258 M 349 234 Q 357 250 366 249 M 399 239 Q 408 256 418 253 M 442 252 Q 452 264 461 262','deb17a',5);
line('M 174 412 Q 170 435 179 445 M 571 443 Q 579 425 574 412','dfb078',5);
// Cream heart-shaped facial disc.
shape('M 374 307 C 326 267 260 279 220 321 C 171 375 183 479 237 524 C 276 560 330 572 376 587 C 427 570 500 559 538 513 C 580 460 577 365 529 323 C 488 286 424 281 374 307 Z',radial('f9eac8','e2c696',347,368,245,244),'bd9060',4);
// Soft feather scallops around the lower face.
line('M 232 510 Q 247 534 270 536 M 281 544 Q 301 554 319 553 M 440 550 Q 464 551 480 538 M 495 530 Q 514 522 525 507','d3af7b',3);
// Cheeks and tired, earnest eyes.
ellipse(246,466,34,19,'db9279',null,0,.54); ellipse(506,475,30,17,'db9279',null,0,.5);
ellipse(291,409,57,61,'fbefcf'); ellipse(466,416,51,56,'fbefcf');
// One half-closed eye: dark pupil cut off by the heavy upper lid.
shape('M 240 410 Q 290 390 343 418 C 335 462 252 463 240 410 Z','674536');
ellipse(310,427,15,21,'332e2b'); ellipse(314,422,5,6,'fff5df');
shape('M 235 410 C 245 355 325 356 348 417 Q 289 399 235 410 Z',gradient('cba16c','b88b58',365,419));
line('M 238 410 Q 289 401 346 418',ink,7);
line('M 246 365 Q 281 350 316 365','977044',5);
// Other eye barely open, with gaze toward the mug.
shape('M 420 432 Q 461 420 509 441 Q 480 461 449 452 Q 432 447 420 432 Z','674536');
ellipse(485,440,11,10,'332e2b'); ellipse(489,437,3,3,'fff1d4');
shape('M 419 430 C 426 381 497 378 513 439 Q 466 425 419 430 Z',gradient('cfaa75','b58a58',389,437));
line('M 421 432 Q 461 425 510 441',ink,7);
line('M 437 389 Q 467 376 493 395','977044',5);
// Small parted beak.
shape('M 348 464 Q 372 447 394 467 L 375 493 Q 367 500 361 486 Z','de913f','9c6537',3);
shape('M 360 485 Q 374 479 383 485 Q 375 507 365 497 Z','7a4930');
line('M 354 468 Q 369 463 381 468','f9bd66',3);
// Pitcher handle behind steel body.
shape('M 588 573 C 540 553 524 601 554 632 Q 565 645 588 637 L 598 618 C 567 629 553 601 574 592 L 595 599 Z','b4c4bb',ink,4);
// Polished steel with a distinct pouring lip at the right.
shape('M 577 541 Q 624 529 675 552 L 721 582 L 682 587 L 657 662 Q 615 688 576 649 L 564 570 Z',gradient('e7ece0','7e9d96',538,674),'526b65',4);
shape('M 579 552 Q 599 553 612 564 L 601 645 Q 590 643 584 632 Z','f9f8e8');
shape('M 637 560 L 672 570 L 657 645 Q 640 658 627 654 Z','8ca8a0');
shape('M 569 550 Q 622 530 678 554 L 718 581 Q 672 573 641 569 Q 592 566 569 550 Z','c2d1c6','637b71',3);
line('M 581 549 Q 621 540 660 552','fff9e8',4);
// Wing grips handle: one clear, rounded shape.
shape('M 520 578 C 551 569 553 604 578 608 Q 600 602 606 620 C 601 649 568 663 545 644 L 514 622 Z',gradient('c3975e','95613d',578,652),ink,4);
line('M 571 620 Q 580 628 593 625 M 565 632 Q 575 639 586 636','e1b57a',3);
// Mug handle first, so its join disappears naturally behind the cup.
shape('M 908 760 C 1009 731 1020 846 950 868 L 901 871 L 898 846 Q 980 855 972 798 Q 968 771 922 789 Z',gradient('fff0ce','d7bb96',757,874),'a78161',5);
line('M 940 776 C 994 763 1001 829 955 848','fff6db',5);
// Ceramic cup: oversized ellipse makes the latte art legible.
shape('M 646 735 C 648 793 654 847 680 883 C 715 934 865 938 900 881 Q 925 830 926 736 Z',gradient('fff1d4','d7b68e',740,925),'a58161',5);
shape('M 663 771 Q 666 839 697 876 Q 718 895 731 898 C 691 840 691 804 691 779 Z','fff8e6');
line('M 708 910 Q 785 935 866 906','bb9976',4);
ellipse(786,737,141,59,'fff5da','a78161',5);
ellipse(786,737,126,46,gradient('79503a','a66e45',697,782),'c39a6c',3);
line('M 682 719 C 727 685 839 688 883 711','d7a775',3);
// Deep coffee-dark cleft separates a huge round lobe from a squished one.
// Unequal lobe heights tilt the off-centre heart; both sides taper to a bent tip.
shape('M 778 738 C 762 696 737 687 714 704 C 676 732 730 753 782 761 C 812 766 833 773 853 765 C 830 758 818 749 826 735 C 845 705 798 697 778 738 Z','fff5da');
line('M 710 720 C 716 705 737 705 750 716','fffdf0',4);
// One escaped foam drip follows the coffee toward the rim.
shape('M 879 751 C 885 744 896 749 895 756 Q 893 766 886 766 C 878 764 876 756 879 751 Z','fff2d4');
// Thin milk arc terminates on the upper edge of the foam, not over its silhouette.
line('M 717 583 C 730 609 741 662 762 716','e2d8bc',11);
line('M 718 583 C 732 610 742 664 763 716','fff9e5',7);
// Gentle steam, kept clear of the big heart.
line('M 862 674 C 889 649 846 632 868 606 C 875 597 878 590 875 579','fff6e0',6,.65);
line('M 905 696 C 925 673 900 663 911 644','fff6e0',4,.56);
// A single milk spot on the beak is the only extra comic beat.
ellipse(385,465,6,5,'fff6dc');
// Hand-drawn Zs drift away from the ruffled crown.
line('M 556 220 L 580 218 L 560 241 L 584 240','8c9c87',5,.8);
line('M 592 167 L 610 165 L 596 183 L 614 182','9fa58b',4,.75);
line('M 620 125 L 633 123 L 623 136 L 636 135','b3ad90',3,.7);

// 2x box downsample. PNG encoder uses a Paeth predictor for compact gradients.
const image = Buffer.alloc(W * H * 3);
for (let y=0;y<H;y++) for (let x=0;x<W;x++) for (let k=0;k<3;k++) {
  const a=((y*2)*N+x*2)*3+k;
  image[(y*W+x)*3+k]=Math.round((pixels[a]+pixels[a+3]+pixels[a+N*3]+pixels[a+N*3+3])/4);
}
function paeth(a,b,c) {
  const p=a+b-c, x=Math.abs(p-a), y=Math.abs(p-b), z=Math.abs(p-c);
  return x<=y && x<=z ? a : y<=z ? b : c;
}
const scan = Buffer.alloc((W*3+1)*H);
for (let y=0;y<H;y++) {
  const row=y*(W*3+1); scan[row]=4;
  for (let x=0;x<W*3;x++) {
    const i=y*W*3+x;
    scan[row+1+x]=(image[i]-paeth(x>=3?image[i-3]:0,y?image[i-W*3]:0,y&&x>=3?image[i-W*3-3]:0))&255;
  }
}
const crcTable=Uint32Array.from({length:256},(_,n)=>{
  for(let j=0;j<8;j++) n=(n&1)?0xedb88320^(n>>>1):n>>>1;
  return n>>>0;
});
function crc32(buf) {
  let c=0xffffffff; for(const b of buf) c=crcTable[(c^b)&255]^(c>>>8); return (c^0xffffffff)>>>0;
}
function chunk(type,data) {
  const name=Buffer.from(type), result=Buffer.alloc(data.length+12);
  result.writeUInt32BE(data.length); name.copy(result,4); data.copy(result,8);
  result.writeUInt32BE(crc32(Buffer.concat([name,data])),data.length+8); return result;
}
const ihdr=Buffer.alloc(13); ihdr.writeUInt32BE(W); ihdr.writeUInt32BE(H,4); ihdr[8]=8; ihdr[9]=2;
const png=Buffer.concat([Buffer.from([137,80,78,71,13,10,26,10]),chunk('IHDR',ihdr),chunk('IDAT',deflateSync(scan,{level:9})),chunk('IEND',Buffer.alloc(0))]);
assert(W===1024 && H===1024 && W<=1024 && H<=1024);
assert(png.length<=1048576,`PNG exceeds limit: ${png.length}`);
const out=process.env.MAKEFUN_OUTPUT_DIR || '/output'; mkdirSync(out,{recursive:true});
writeFileSync(join(out,'entry.png'),png);
writeFileSync(join(out,'entry.txt'),"Half asleep. Whole heart. Almost symmetrical.\n");
console.log(`${png.length} bytes; ${W}x${H}`);
