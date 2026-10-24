/** 模板以文字常量内联到 bundle；运行时不依赖源码路径或外部资源。 */
export const BUILTIN_NOTE_TEMPLATES: readonly { readonly id: string; readonly file: string; readonly text: string }[] = Object.freeze([
  Object.freeze({ id: 'meeting', file: '会议纪要.md', text: `---
format: 1
id: meeting
name: 会议纪要
system:
  domain: { show: true, default: work }
  project: { show: true }
  related: { show: true }
fields:
  - { key: meeting_time, label: 时间, type: datetime, default: now }
  - { key: place, label: 地点, type: text }
  - { key: attendees, label: 参会, type: people }
  - key: kind
    label: 会议类型
    type: select
    options:
      - { key: weekly, label: 例会 }
      - { key: special, label: 专题会 }
      - { key: other, label: 其他 }
    default: weekly
list: [meeting_time, attendees, place, $actions]
actions: [split_tasks]
---
## 议题

## 结论

## 待办
- [ ] 
` }),
  Object.freeze({ id: 'journal', file: '感悟.md', text: `---
format: 1
id: journal
name: 感悟
system:
  domain: { show: true, default: daily }
  related: { show: true }
fields:
  - key: mood
    label: 心情
    type: select
    options:
      - { key: calm, label: 平静 }
      - { key: happy, label: 开心 }
      - { key: low, label: 低落 }
      - { key: anxious, label: 焦虑 }
  - { key: tags, label: 标签, type: tags }
list: [$businessDate, $updated]
actions: [quick_capture]
---
` }),
  Object.freeze({ id: 'reading', file: '读书笔记.md', text: `---
format: 1
id: reading
name: 读书笔记
system:
  domain: { show: true, default: daily }
  project: { show: true }
  related: { show: true }
fields:
  - { key: book, label: 书名, type: text }
  - { key: author, label: 作者, type: text }
  - { key: chapter, label: 章节, type: text }
  - { key: progress, label: 进度, type: number }
  - { key: source_url, label: 链接, type: url }
list: [book, chapter, $updated]
actions: []
---
## 摘录

## 想法
` }),
])
