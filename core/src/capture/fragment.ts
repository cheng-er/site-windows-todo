/** 对齐与时间证据共用规范化；圈号须在 NFKC 变为数字之前移除。 */
export const normalizeCaptureFragment = (text: string): string => text.replace(/^[\s①-⑳]+/u, '').normalize('NFKC')
  .replace(/^\s*(?:\(\d{1,2}\)|\d{1,2}[.、])\s*/u, '').replace(/^[\s，,；;。、:：]+|[\s，,；;。、:：]+$/g, '')
