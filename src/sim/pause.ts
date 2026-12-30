/** Long work in pieces: call it between them, and whenever `most` ms have gone by it lets the page answer a touch and draw a picture. */
export function pacer(most = 8): () => Promise<void> {
  let from = performance.now();
  return async () => {
    if (performance.now() - from < most) return;
    await new Promise((done) => setTimeout(done, 0));
    from = performance.now();
  };
}
