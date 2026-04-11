import { patchStateFromRealtimeUserProgress } from "./catalog.js";

/** Factory del handler Realtime para `user_progress` (parche incremental + `render` sin recargar catálogo). */
export function createHandleUserProgressRealtime(deps) {
  const {
    getState,
    safeRefreshCatalog,
    render,
    rebuildRecentActivity,
    refreshTopTiersData,
    refreshActivityInteractions,
  } = deps;

  return async function handleUserProgressRealtime(payload) {
    const state = getState();
    if (state.loading) {
      const queue = Array.isArray(state.realtimeUserProgressQueue) ? state.realtimeUserProgressQueue : [];
      queue.push(payload);
      if (queue.length > 40) queue.shift();
      state.realtimeUserProgressQueue = queue;
      return;
    }
    if (Date.now() < state.ignoreRealtimeUntilMs) return;
    if (!state.session || state.publicUsername) {
      await safeRefreshCatalog();
      render();
      return;
    }
    const patched = patchStateFromRealtimeUserProgress(state, payload);
    if (!patched) {
      await safeRefreshCatalog();
      render();
      return;
    }
    rebuildRecentActivity();
    await refreshTopTiersData(undefined, { fetch: false });
    await refreshActivityInteractions();
    /* render() completo: mantiene actividad reciente y listeners coherentes (parcial sería más rápido pero exige delegación o parches DOM). */
    render();
  };
}
