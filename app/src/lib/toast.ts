/** 提示条语气：error 左边画红（`.toast.err`），其余中性。由调用处显式给，不从文案猜。 */
export type ToastTone = 'info' | 'error'
export type ToastFn = (text: string, opts?: { sub?: string; undo?: () => void; tone?: ToastTone }) => void
