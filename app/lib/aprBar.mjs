/** The fill of the bar under an APR figure, 0 to 1 on a straight scale: 100% or more fills it. */
export const aprFill = (apr) => (apr == null || !Number.isFinite(apr) || apr <= 0 ? 0 : Math.min(1, apr / 100));
