// createTypes.mjs: which pool types the Create pool flow offers a wallet. Simple creation is the create-pool switch; Concentrated also needs create-clmm (default off).
// Apart from React so node --test pins it; app/pools/page.tsx and the Find a pool panel ask it, so no concentrated create path shows with create-clmm off.

/** @param {{ createPool: boolean, createClmm: boolean }} on the two switches for this wallet */
export function createTypes({ createPool, createClmm }) {
  if (!createPool) return [];
  return createClmm ? ["simple", "concentrated"] : ["simple"];
}

/** @param {"simple" | "concentrated"} type @param {{ createPool: boolean, createClmm: boolean }} on */
export const canCreate = (type, on) => createTypes(on).includes(type);
