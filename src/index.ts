// The package's plugin entry (`.`): the write side a plugin inlines at build.
//
// It is a leaf on purpose: no filesystem, no Pi API, no host internals, and no
// reader, so a plugin bundle carries only what it calls. The box itself lives in
// `slot.ts`, which `contribute()` enters through its adoption path.

export { CONTRACT_VERSION, CONTRIBUTIONS } from "./slot.ts";
export { contribute } from "./contribute.ts";
export type * from "./types.ts";
