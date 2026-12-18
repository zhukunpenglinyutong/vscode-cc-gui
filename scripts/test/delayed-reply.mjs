// Keep the packaged host suites executable by Node 20, which predates Promise.withResolvers.
export function delayedReply() {
  let resolve;
  const promise = new Promise(done => { resolve = done; });
  return { promise, resolve };
}
