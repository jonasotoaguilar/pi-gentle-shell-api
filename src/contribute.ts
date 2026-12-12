// The supported write path: a plugin stores its contribution here and never
// writes the box by hand.
//
// `contributionSlot()` is what installs the first-wins wrapper on `set`, so
// going through it is what makes a repeated id refuse a second value and record
// the refusal, even when this is the first call in the process.

import { contributionSlot } from "./slot.ts";
import type { Contribution } from "./types.ts";

/** Contribute rows, a sidebar section, a palette command or header rows to the shell. */
export function contribute(contribution: Contribution): void {
	contributionSlot().set(contribution.id, contribution);
}
