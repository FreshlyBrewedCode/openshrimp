import type { Measure } from "./measure.ts";

/**
 * Space Grotesk's advance widths in 1/1000 em at weights 500, 600 and 700 (measured once in
 * Chromium from the lab's bundled fonts; the round-5 boards were fitted with the same table,
 * `docs/design/rounds/r5b-boards.cjs`). A measure for tests that should fit texts as the real
 * font does, without a browser; the Rust core bakes its own metrics from the font files.
 */
const CHARS =
  " !\"#$%&'()*+,-./0123456789:;<=>?@ABCDEFGHIJKLMNOPQRSTUVWXYZ[\\]^_`abcdefghijklmnopqrstuvwxyz{|}~°·…";

const ADV: Record<number, number[]> = {
  500: [
    255, 276, 470, 632, 609, 765, 598, 273, 389, 383, 530, 620, 273, 443, 276, 379, 645, 435, 598,
    606, 630, 599, 615, 559, 611, 615, 276, 276, 620, 620, 620, 579, 1020, 632, 663, 643, 665, 559,
    537, 661, 656, 254, 602, 618, 544, 874, 667, 673, 603, 673, 632, 609, 588, 669, 619, 887, 641,
    617, 577, 347, 379, 347, 620, 620, 288, 577, 641, 592, 641, 584, 439, 640, 615, 256, 258, 551,
    256, 857, 615, 615, 641, 641, 387, 525, 458, 614, 544, 792, 593, 614, 519, 449, 249, 449, 620,
    388, 203, 739,
  ],
  600: [
    255, 287, 492, 634, 608, 761, 594, 284, 393, 387, 535, 620, 284, 438, 287, 384, 646, 444, 596,
    607, 633, 600, 617, 556, 606, 617, 287, 287, 620, 620, 620, 579, 1017, 633, 663, 643, 665, 556,
    535, 661, 656, 259, 606, 622, 543, 878, 668, 674, 603, 674, 632, 608, 588, 671, 618, 892, 642,
    621, 576, 352, 384, 352, 620, 620, 292, 577, 639, 589, 639, 581, 437, 639, 615, 261, 263, 558,
    261, 855, 615, 613, 639, 639, 391, 525, 457, 615, 546, 788, 592, 615, 519, 458, 253, 458, 620,
    391, 210, 769,
  ],
  700: [
    254, 298, 514, 636, 606, 758, 591, 294, 398, 390, 540, 620, 294, 432, 298, 388, 648, 452, 594,
    608, 636, 600, 618, 554, 600, 618, 298, 298, 620, 620, 620, 578, 1014, 634, 664, 644, 666, 554,
    534, 662, 656, 264, 610, 626, 542, 882, 670, 676, 604, 676, 632, 606, 588, 672, 618, 898, 644,
    624, 576, 358, 388, 358, 620, 620, 296, 578, 638, 586, 638, 577, 436, 638, 616, 266, 268, 564,
    266, 854, 616, 612, 638, 638, 396, 524, 456, 616, 548, 784, 592, 616, 518, 466, 258, 466, 620,
    394, 218, 798,
  ],
};

/** Measures with the table above (an unknown character counts 0.6 em). */
export const spaceGroteskMeasure: Measure = (text, size, weight, letterSpacing) => {
  const table = ADV[weight] ?? ADV[600]!;
  let em = 0;
  for (const ch of text) {
    const i = CHARS.indexOf(ch);
    em += (i < 0 ? 600 : table[i]!) / 1000 + letterSpacing;
  }
  return em * size;
};
