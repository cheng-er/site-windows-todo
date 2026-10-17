/** 取消等待时也接住迟到的结果/拒绝；底层 I/O 仍须接收同一 signal。 */
export function abortable<T>(task: Promise<T>, signal: AbortSignal): Promise<T> {
  if (signal.aborted) {
    void task.catch(() => {})
    return Promise.reject(signal.reason)
  }
  return new Promise((resolve, reject) => {
    const abort = () => { reject(signal.reason) }
    signal.addEventListener('abort', abort, { once: true })
    void task.then(resolve, reject).finally(() => { signal.removeEventListener('abort', abort) })
  })
}
