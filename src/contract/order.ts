// One ordering for every list the contract resolves: `(order, owner, id)`.
//
// The owner is part of the identity, so it is part of the order. Two plugins that happen to pick the
// same `order` for their page or their row block must still draw in a fixed sequence, and a reload
// that changes module evaluation order must not move anything. Ids are compared by UTF-16 code unit,
// never with `localeCompare`, so the host locale cannot reorder a shell either.

/** One entry of any list the contract orders. */
export interface Ordered {
	readonly owner: string;
	readonly id: string;
	readonly order?: number;
}

/** A `order` that can sort: a finite number. `NaN` and `Infinity` are not positions but bugs. */
export function sortableOrder(value: unknown): number | undefined {
	return typeof value === "number" && Number.isFinite(value) ? value : undefined;
}

/** A finite `order` first, ascending; then every tie by owner, then by id. */
export function compareOrdered(left: Ordered, right: Ordered): number {
	const leftOrder = sortableOrder(left.order);
	const rightOrder = sortableOrder(right.order);
	if (leftOrder !== undefined && rightOrder !== undefined) {
		if (leftOrder !== rightOrder) return leftOrder - rightOrder;
	} else if (leftOrder !== undefined) {
		return -1;
	} else if (rightOrder !== undefined) {
		return 1;
	}
	const byOwner = compareCodeUnits(left.owner, right.owner);
	return byOwner !== 0 ? byOwner : compareCodeUnits(left.id, right.id);
}

/** Code-unit order, for the same reason the registry encodes keys instead of joining them. */
export function compareCodeUnits(left: string, right: string): number {
	if (left === right) return 0;
	return left < right ? -1 : 1;
}
