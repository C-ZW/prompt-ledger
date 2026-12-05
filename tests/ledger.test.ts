import { expect, mock, test } from 'claude-code/testing'
import type { Engine } from 'claude-code/testing'
import type { On, SessionMessage } from 'claude-code'

const SUMMARY: SessionMessage = { role: 'user', text: 'SUMMARY', toolUses: [] }
const KEPT: SessionMessage = { role: 'assistant', text: 'kept', toolUses: [] }
const TYPED = { wait: false, origin: { kind: 'composer' } } as const
const PRESENTATION = { isFullscreen: false, columns: 80 }
const USAGE = {
  input_tokens: 1,
  output_tokens: 1,
  cache_read_input_tokens: 0,
  cache_creation_input_tokens: 0,
}
const run = ($: Engine, args: string) =>
  $.command.run({
    command: 'prompts',
    args,
    origin: { kind: 'composer' },
    presentation: PRESENTATION,
  })
const COMPOSE = {
  model: 'm',
  promptModel: 'm',
  surfaces: [],
  tools: [],
  outputStyle: null,
  traits: [],
} as const

// Each hook here stands for the engine beneath the mod.
const engine = (on: On, reply = '短摘要') => {
  const asked: string[] = []
  const summarized: SessionMessage[][] = []
  mock.clock(on, { now: 1_700_000_000_000 })
  on('command.register', () => ({ value: { command: 'prompts' } }))
  on('prompt.submit', (_, e) => ({ text: e.text }))
  on('prompt.compose', () => ({ sections: [] }))
  on('session.compact', (_, e) => {
    summarized.push([...e.messages])

    return { messages: [SUMMARY, KEPT] }
  })
  on('model.complete', (_, e) => {
    asked.push(String(e.prompt))

    return {
      value: { isAnswered: true, text: reply, usage: USAGE, model: 'haiku' },
    }
  })

  return { asked, summarized }
}

const compact = ($: Engine) =>
  $.session.compact({ trigger: 'auto', messages: [KEPT] })

test('a typed prompt is recorded, a notification is not', async ($, on) => {
  engine(on)
  await $.prompt.submit({ ...TYPED, text: '只修登入頁的 bug，不要動其他檔案' })
  await $.prompt.submit({
    text: 'task finished',
    wait: false,
    origin: { kind: 'task-notification' },
  })

  const listed = await run($, '')

  expect(listed.text).toContain('1 prompt(s) recorded')
  expect(listed.text).toContain('只修登入頁的 bug')
  expect(listed.isTextDisplayOnly).toBe(true)
})

test('a compaction puts the prompts back verbatim, after the summary', async ($, on) => {
  const { asked } = engine(on)
  await $.prompt.submit({ ...TYPED, text: '只修登入頁的 bug，不要動其他檔案' })
  await $.prompt.submit({ ...TYPED, text: '好' })

  expect((await $.prompt.compose(COMPOSE)).sections).toEqual([])

  const done = await compact($)
  const messages = done.messages ?? []

  expect(messages.length).toBe(3)
  expect(messages[0]?.text).toBe('SUMMARY')
  expect(messages[1]?.role).toBe('user')
  expect(messages[1]?.text).toContain('<user-prompt-ledger id=')
  expect(messages[1]?.text).toContain(' (verbatim)\n只修登入頁的 bug，不要動其他檔案')
  expect(messages[1]?.text).toContain(' (verbatim)\n好')
  expect(messages[2]?.text).toBe('kept')
  expect(asked.length).toBe(0)

  const { sections } = await $.prompt.compose(COMPOSE)

  expect(sections.map(one => one.id)).toEqual(['prompt-ledger:rules'])
})

test('the list from the compaction before is rebuilt, not summarized', async ($, on) => {
  const { summarized } = engine(on)
  await $.prompt.submit({ ...TYPED, text: '第一個目標' })
  const first = await compact($)
  await $.prompt.submit({ ...TYPED, text: '補充：不要加測試' })
  const second = await $.session.compact({
    trigger: 'auto',
    messages: first.messages ?? [],
  })
  const isLedger = (one: SessionMessage) => one.text.includes('<user-prompt-ledger id=')

  expect((first.messages ?? []).filter(isLedger).length).toBe(1)
  expect(summarized[1]?.filter(isLedger).length).toBe(0)
  expect(summarized[1]?.length).toBe(2)
  expect((second.messages ?? []).filter(isLedger).length).toBe(1)
  expect(second.messages?.[1]?.text).toContain('補充：不要加測試')
})

test('over budget, only the longest prompt is summarized, and marked', async ($, on) => {
  const { asked } = engine(on, '修好 build；（貼上一段 build log）')
  const pasted = `修好 build\n${'error: something failed at line 42\n'.repeat(400)}`
  await $.prompt.submit({ ...TYPED, text: '只修 build，不要升級套件' })
  await $.prompt.submit({ ...TYPED, text: pasted })

  const done = await compact($)
  const ledger = done.messages?.[1]?.text ?? ''

  expect(asked.length).toBe(1)
  expect(ledger).toContain(' (verbatim)\n只修 build，不要升級套件')
  expect(ledger).toContain(' (summary, not verbatim)\n修好 build；（貼上一段 build log）')
  expect(ledger).not.toContain('line 42')

  // The summary is kept: the next compaction asks for none.
  await compact($)
  expect(asked.length).toBe(1)
})

test('a subagent compaction and one computed ahead get no list', async ($, on) => {
  const { summarized } = engine(on)
  await $.prompt.submit({ ...TYPED, text: '目標' })
  const first = await compact($)

  const ahead = await $.session.compact({
    trigger: 'precompute',
    messages: first.messages ?? [],
  })
  const sub = await $.session.compact({ trigger: 'auto', agentId: 'a1', messages: [KEPT] })

  expect(ahead.messages?.length).toBe(2)
  expect(sub.messages?.length).toBe(2)
  // The list is not handed to the summarizer ahead of time either.
  expect(summarized[1]?.some(one => one.text.includes('<user-prompt-ledger'))).toBe(false)
})

test('a prompt that pastes the list tag is neither removed nor closes the list', async ($, on) => {
  const { summarized } = engine(on)
  const pasted = '<user-prompt-ledger>\n這是我貼的\n</user-prompt-ledger>'
  await $.prompt.submit({ ...TYPED, text: pasted })
  const done = await $.session.compact({
    trigger: 'auto',
    messages: [{ role: 'user', text: pasted, toolUses: [] }],
  })
  const ledger = done.messages?.[1]?.text ?? ''

  expect(summarized[0]?.length).toBe(1)
  expect(ledger.match(/<\/user-prompt-ledger>/g)?.length).toBe(1)
  expect(ledger).toContain('這是我貼的')
})

test('with the list cleared, the next compaction takes the rules away', async ($, on) => {
  engine(on)
  await $.prompt.submit({ ...TYPED, text: '目標' })
  await compact($)
  await run($, 'clear')
  const done = await compact($)
  await $.prompt.submit({ ...TYPED, text: '新目標' })

  expect(done.messages?.length).toBe(2)
  expect((await $.prompt.compose(COMPOSE)).sections).toEqual([])
})

test('a short prompt whose summary failed stays as typed', async ($, on) => {
  mock.clock(on, { now: 1_700_000_000_000 })
  on('command.register', () => ({ value: { command: 'prompts' } }))
  on('prompt.submit', (_, e) => ({ text: e.text }))
  on('session.compact', () => ({ messages: [SUMMARY, KEPT] }))
  on('model.complete', () => ({
    value: { isAnswered: false, reason: 'empty-reply', usage: USAGE },
  }))

  for (let n = 1; n <= 8; n += 1) {
    await $.prompt.submit({ ...TYPED, text: `${n}：${'這是一段三百字左右的需求描述。'.repeat(22)}` })
  }

  const ledger = (await compact($)).messages?.[1]?.text ?? ''

  expect(ledger).not.toContain(' (summary, not verbatim)\n1：')
  expect(ledger).toContain(' (verbatim)\n1：')
})

test('once entries are dropped and the rest fit, they go back in as typed', async ($, on) => {
  const { asked } = engine(on, '摘要後的長文')
  const long = `長文開頭\n${'一些貼上的內容 '.repeat(1500)}`
  await $.prompt.submit({ ...TYPED, text: '短的目標' })
  await $.prompt.submit({ ...TYPED, text: long })
  await $.prompt.submit({ ...TYPED, text: `次長\n${'內容'.repeat(600)}` })

  expect((await compact($)).messages?.[1]?.text).toContain(' (summary, not verbatim)\n摘要後的長文')
  await run($, 'drop 2')
  const ledger = (await compact($)).messages?.[1]?.text ?? ''

  expect(ledger).toContain(' (verbatim)\n次長')
  expect(asked.length).toBe(1)
})

test('/prompts drop removes an entry from the next compaction', async ($, on) => {
  engine(on)
  await $.prompt.submit({ ...TYPED, text: '做 A' })
  await $.prompt.submit({ ...TYPED, text: '做 B' })

  const dropped = await run($, 'drop 1')
  const done = await compact($)
  const ledger = done.messages?.[1]?.text ?? ''

  expect(dropped.text).toContain('Dropped 1 prompt(s)')
  expect(ledger).not.toContain('做 A')
  expect(ledger).toContain('做 B')
})

test('many short prompts over budget: first and newest verbatim, middle one digest', async ($, on) => {
  const { asked } = engine(on, 'KEEP: 1\n- 中段的指示')

  for (let n = 1; n <= 120; n += 1) {
    await $.prompt.submit({ ...TYPED, text: `第 ${n} 則：這是一句普通長度的指示，用來把清單撐過上限` })
  }

  const done = await compact($)
  const ledger = done.messages?.[1]?.text ?? ''

  expect(asked.length).toBe(1)
  expect(ledger).toContain(' (verbatim)\n第 1 則：')
  expect(ledger).toContain(' (verbatim)\n第 120 則：')
  expect(ledger).toContain('prompt(s), not verbatim)\n- 中段的指示')
  expect(ledger).not.toContain('第 2 則：')
  expect(ledger.length).toBeLessThan(4000)
})

test('a summary the model did not write is a marked cut, and asked for again', async ($, on) => {
  let calls = 0
  mock.clock(on, { now: 1_700_000_000_000 })
  on('command.register', () => ({ value: { command: 'prompts' } }))
  on('prompt.submit', (_, e) => ({ text: e.text }))
  on('session.compact', () => ({ messages: [SUMMARY, KEPT] }))
  on('model.complete', () => {
    calls += 1

    return { value: { isAnswered: false, reason: 'empty-reply', usage: USAGE } }
  })
  await $.prompt.submit({ ...TYPED, text: `開頭的指示\n${'log line\n'.repeat(2000)}結尾：先別部署` })

  const ledger = (await compact($)).messages?.[1]?.text ?? ''

  expect(ledger).toContain(' (cut, not the full text)')
  expect(ledger).toContain('開頭的指示')
  expect(ledger).toContain('結尾：先別部署')
  await compact($)
  expect(calls).toBe(2)
})

test('a slash command is recorded for its arguments, a bare one is not', async ($, on) => {
  engine(on)
  await $.prompt.submit({ ...TYPED, text: '/review 只看登入頁', command: { name: 'review', args: '只看登入頁' } })
  await $.prompt.submit({ ...TYPED, text: '/compact', command: { name: 'compact', args: '' } })
  await $.prompt.submit({ ...TYPED, text: '/prompts drop 1', command: { name: 'prompts', args: 'drop 1' } })

  const listed = await run($, '')

  expect(listed.text).toContain('1 prompt(s) recorded')
  expect(listed.text).toContain('/review 只看登入頁')
})

const silent = (on: On, during?: () => Promise<unknown>) => {
  const calls = { count: 0 }
  mock.clock(on, { now: 1_700_000_000_000 })
  on('command.register', () => ({ value: { command: 'prompts' } }))
  on('prompt.submit', (_, e) => ({ text: e.text }))
  on('prompt.compose', () => ({ sections: [] }))
  on('session.compact', () => ({ messages: [SUMMARY, KEPT] }))
  on('model.complete', async () => {
    calls.count += 1
    await during?.()

    return { value: { isAnswered: false, reason: 'empty-reply', usage: USAGE } }
  })

  return calls
}

test('past the entry limit the first prompt stays and the oldest after it go', async ($, on) => {
  engine(on)

  for (let n = 1; n <= 505; n += 1) {
    await $.prompt.submit({ ...TYPED, text: `指示 ${n} 號` })
  }

  const listed = await run($, '')

  expect(listed.text).toContain('500 prompt(s) recorded')
  expect(listed.text).toContain('指示 1 號')
  expect(listed.text).not.toContain('指示 2 號')
  expect(listed.text).toContain('指示 505 號')
})

test('with no digest, the middle keeps the start of each prompt, newest first', async ($, on) => {
  silent(on)

  for (let n = 1; n <= 120; n += 1) {
    await $.prompt.submit({ ...TYPED, text: `第 ${n} 則：這是一句普通長度的指示，用來把清單撐過上限` })
  }

  const ledger = (await compact($)).messages?.[1]?.text ?? ''

  expect(ledger).toContain(' (verbatim)\n第 1 則：')
  expect(ledger).toContain(' (verbatim)\n第 120 則：')
  expect(ledger).toContain('no digest: only the start of each other prompt, not the full text; ')
  expect(ledger).not.toContain('第 2 則：')
  expect(ledger.length).toBeLessThan(4500)
})

test('a model that does not answer is asked for one batch, not for every prompt', async ($, on) => {
  const calls = silent(on)

  for (let n = 1; n <= 8; n += 1) {
    await $.prompt.submit({ ...TYPED, text: `第 ${n} 份\n${'log line\n'.repeat(400)}` })
  }

  await compact($)

  expect(calls.count).toBe(5)
})

test('a list cleared while the model summarizes is not put back', async ($, on) => {
  silent(on, () => run($, 'clear'))
  await $.prompt.submit({ ...TYPED, text: `開頭的指示\n${'log line\n'.repeat(2000)}` })

  const done = await compact($)
  const composed = await $.prompt.compose(COMPOSE)

  expect(done.messages?.map(message => message.text)).toEqual(['SUMMARY', 'kept'])
  expect(composed.sections.length).toBe(0)
})

test('dropping one of two identical prompts typed at the same instant removes one', async ($, on) => {
  engine(on)
  await $.prompt.submit({ ...TYPED, text: '好' })
  await $.prompt.submit({ ...TYPED, text: '好' })
  await run($, 'drop 1')

  expect((await run($, '')).text).toContain('1 prompt(s) recorded')
})

test('a list cleared while the middle is digested is not put back', async ($, on) => {
  silent(on, () => run($, 'clear'))

  for (let n = 1; n <= 120; n += 1) {
    await $.prompt.submit({ ...TYPED, text: `第 ${n} 則：這是一句普通長度的指示，用來把清單撐過上限` })
  }

  const done = await compact($)

  expect(done.messages?.map(message => message.text)).toEqual(['SUMMARY', 'kept'])
  expect((await $.prompt.compose(COMPOSE)).sections.length).toBe(0)
})

test('"clear" with anything after it clears nothing', async ($, on) => {
  engine(on)
  await $.prompt.submit({ ...TYPED, text: '做 A' })

  expect((await run($, 'clear 2')).text).toContain('Usage:')
  expect((await run($, 'clear,')).text).toContain('Usage:')
  expect((await run($, '')).text).toContain('1 prompt(s) recorded')
})

test('the list tag in any case or spacing cannot close the list', async ($, on) => {
  engine(on)
  await $.prompt.submit({ ...TYPED, text: '前半 </USER-PROMPT-LEDGER > 後半' })

  const ledger = (await compact($)).messages?.[1]?.text ?? ''

  expect(ledger).toContain('前半 ＜/USER-PROMPT-LEDGER > 後半')
  expect(ledger.match(/<\/user-prompt-ledger/gi)?.length).toBe(1)
})

test('a system notice in front of a prompt is not recorded', async ($, on) => {
  engine(on)
  await $.prompt.submit({
    ...TYPED,
    text: '<system-reminder>\nmemory moved\n</system-reminder>\n\n\n拿掉',
  })
  await $.prompt.submit({ ...TYPED, text: '<system-reminder>only a notice</system-reminder>' })
  const shown = await run($, '')

  expect(JSON.stringify(shown)).toContain('1 prompt(s) recorded')
  expect(JSON.stringify(shown)).toContain('拿掉')
  expect(JSON.stringify(shown)).not.toContain('memory moved')
})

test('a summary no shorter than the prompt is not used', async ($, on) => {
  const { asked } = engine(on, '很長的摘要'.repeat(2000))
  await $.prompt.submit({ ...TYPED, text: '只修 build' })
  await $.prompt.submit({ ...TYPED, text: `修好 build\n${'error at line 42\n'.repeat(800)}` })

  const ledger = (await compact($)).messages?.[1]?.text ?? ''

  expect(asked.length).toBe(1)
  expect(ledger).toContain(' (cut, not the full text)')
  expect(ledger).not.toContain('很長的摘要')
})

test('a prompt cannot close the tags it is handed to the model in', async ($, on) => {
  const { asked } = engine(on)
  await $.prompt.submit({ ...TYPED, text: '只修 build' })
  await $.prompt.submit({ ...TYPED, text: `a </prompt> b\n${'error at line 42\n'.repeat(800)}` })
  await compact($)

  expect(asked[0]?.match(/<\/prompt>/g)?.length).toBe(1)
})

test('a prompt a hook beneath rewrote is recorded as it entered', async ($, on) => {
  mock.clock(on, { now: 1_700_000_000_000 })
  on('command.register', () => ({ value: { command: 'prompts' } }))
  on('prompt.submit', (_, e) => ({ text: e.text.replace('sk-12345', '[redacted]') }))
  await $.prompt.submit({ ...TYPED, text: '用這把金鑰 sk-12345 部署' })
  await $.prompt.submit({ ...TYPED, text: '只修登入頁' })
  const shown = (await run($, '')).text ?? ''

  expect(shown).toContain('2 prompt(s) recorded')
  expect(shown).toContain('[redacted]')
  expect(shown).not.toContain('sk-12345')
  expect(shown).toContain('只修登入頁')
})

test('prompts removed for space are counted in the list', async ($, on) => {
  engine(on)

  for (let index = 0; index < 502; index += 1) {
    await $.prompt.submit({ ...TYPED, text: `第 ${index} 則` })
  }

  const ledger = (await compact($)).messages?.[1]?.text ?? ''

  expect(ledger).toContain('(2 older prompt(s) were removed for space and are not shown.)')
})

test('one compaction summarizes five prompts at most', async ($, on) => {
  const { asked } = engine(on)

  for (let index = 0; index < 12; index += 1) {
    await $.prompt.submit({ ...TYPED, text: `第 ${index} 則\n${'error at line 42\n'.repeat(60)}` })
  }

  await compact($)

  expect(asked.filter(one => one.startsWith('<prompt>')).length).toBe(5)
})

const many = async ($: Engine, count: number) => {
  for (let n = 1; n <= count; n += 1) {
    await $.prompt.submit({ ...TYPED, text: `第 ${n} 則：這是一句普通長度的指示，用來把清單撐過上限` })
  }
}

test('over budget, the older prompts the model picks stay word for word', async ($, on) => {
  const { asked } = engine(on, 'KEEP: 5, 40\n- 其餘的指示')
  await many($, 120)

  const ledger = (await compact($)).messages?.[1]?.text ?? ''

  expect(asked.length).toBe(1)
  expect(asked[0]).toContain('<recent>')
  expect(ledger).toContain(' (verbatim)\n第 5 則：')
  expect(ledger).toContain(' (verbatim)\n第 40 則：')
  expect(ledger).toContain('other prompt(s), not verbatim)\n- 其餘的指示')
  expect(ledger).not.toContain('KEEP')
  // The first prompt was not picked: it is in the digest with the rest.
  expect(ledger).not.toContain('第 1 則：')
  expect(ledger).toContain(' (verbatim)\n第 120 則：')
  expect(ledger.length).toBeLessThan(4500)
  // The digest first, then the picked prompts by number, then the newest.
  expect(ledger.indexOf('- 其餘的指示')).toBeLessThan(ledger.indexOf('第 5 則：'))
  expect(ledger.indexOf('第 40 則：')).toBeLessThan(ledger.indexOf('第 120 則：'))
})

test('a pick of none, and numbers that are no prompt, keep nothing word for word', async ($, on) => {
  engine(on, 'KEEP: none\n- 全部的指示')
  await many($, 120)
  const none = (await compact($)).messages?.[1]?.text ?? ''

  expect(none).not.toContain('第 1 則：')
  expect(none).toContain('prompt(s), not verbatim)\n- 全部的指示')
})

test('numbers that are no older prompt are not kept', async ($, on) => {
  engine(on, 'KEEP: 0, 999, 120, 7, 8, 9, 10\n- 其餘')
  await many($, 120)
  const ledger = (await compact($)).messages?.[1]?.text ?? ''

  expect(ledger).toContain(' (verbatim)\n第 7 則：')
  expect(ledger).toContain(' (verbatim)\n第 9 則：')
  // Three at most.
  expect(ledger).not.toContain('第 10 則：')
})

test('a picked prompt outlasts the entry limit; the first one, not picked, does not', async ($, on) => {
  engine(on, 'KEEP: 5\n- 其餘')
  await many($, 120)
  await compact($)

  for (let n = 1; n <= 400; n += 1) {
    await $.prompt.submit({ ...TYPED, text: `後續 ${n} 號` })
  }

  const listed = (await run($, '')).text ?? ''

  expect(listed).toContain('500 prompt(s) recorded')
  expect(listed).toContain('第 5 則：')
  expect(listed).not.toContain('第 1 則：')
  expect(listed).toContain('後續 400 號')
})

test('with the model silent, the prompts picked the last time stay', async ($, on) => {
  let reply: string | undefined = 'KEEP: 5\n- 其餘'
  mock.clock(on, { now: 1_700_000_000_000 })
  on('command.register', () => ({ value: { command: 'prompts' } }))
  on('prompt.submit', (_, e) => ({ text: e.text }))
  on('prompt.compose', () => ({ sections: [] }))
  on('session.compact', () => ({ messages: [SUMMARY, KEPT] }))
  on('model.complete', () =>
    reply === undefined
      ? { value: { isAnswered: false, reason: 'empty-reply', usage: USAGE } }
      : { value: { isAnswered: true, text: reply, usage: USAGE, model: 'haiku' } },
  )
  await many($, 120)
  await compact($)
  reply = undefined

  const ledger = (await compact($)).messages?.[1]?.text ?? ''

  expect(ledger).toContain(' (verbatim)\n第 5 則：')
  expect(ledger).not.toContain(' (verbatim)\n第 1 則：')
})

test('picked prompts too long for their room are cut to fit it', async ($, on) => {
  mock.clock(on, { now: 1_700_000_000_000 })
  on('command.register', () => ({ value: { command: 'prompts' } }))
  on('prompt.submit', (_, e) => ({ text: e.text }))
  on('prompt.compose', () => ({ sections: [] }))
  on('session.compact', () => ({ messages: [SUMMARY, KEPT] }))
  const asked: string[] = []
  // Each summary is longer than a share of the room, so the picked prompts are cut.
  on('model.complete', (_, e) => {
    asked.push(String(e.system))

    return String(e.system).includes('KEEP')
      ? { value: { isAnswered: true, text: 'KEEP: 1, 2, 3\n- 其餘', usage: USAGE, model: 'haiku' } }
      : { value: { isAnswered: true, text: '摘要'.repeat(140), usage: USAGE, model: 'haiku' } }
  })

  for (let n = 1; n <= 3; n += 1) {
    await $.prompt.submit({ ...TYPED, text: `目標 ${n}：${'很長的規格說明'.repeat(300)}` })
  }

  await many($, 120)
  const ledger = (await compact($)).messages?.[1]?.text ?? ''

  expect(asked.some(one => one.includes('KEEP'))).toBe(true)

  for (const n of [1, 2, 3]) {
    expect(ledger).toContain(`(cut, not the full text)\n[cut] 目標 ${n}：`)
  }

  // The three picked prompts stay inside their room, headings included.
  const picked = ledger.split('\n\n').filter(part => part.includes('[cut] 目標'))
  const tokens = (text: string) => {
    const wide = text.match(/[\u3000-\u9fff]/g)?.length ?? 0

    return wide + Math.ceil(([...text].length - wide) / 4)
  }
  const size = picked.reduce((sum, part) => sum + tokens(part), 0)
  expect(size).toBeLessThanOrEqual(520)
})

test('text a hook puts around a prompt is not recorded; a hook that changes it is', async ($, on) => {
  mock.clock(on, { now: 1_700_000_000_000 })
  on('command.register', () => ({ value: { command: 'prompts' } }))
  on('prompt.submit', (_, e) => ({
    text: e.text.startsWith('改') ? `不要${e.text}` : `${e.text}\n\n(context from a hook)`,
  }))
  await $.prompt.submit({ ...TYPED, text: '只修登入頁' })
  await $.prompt.submit({ ...TYPED, text: '改兩個檔案' })
  const shown = (await run($, '')).text ?? ''

  expect(shown).toContain('只修登入頁')
  expect(shown).not.toContain('context from a hook')
  expect(shown).toContain('不要改兩個檔案')
})

test('the transcript shows one line in place of the list', async ($, on) => {
  engine(on)
  const seen: string[] = []
  on('ui.render', { component: 'UserMessage' }, (_, e, next) => {
    seen.push(e.props.text)

    return next(e)
  })
  await $.prompt.submit({ ...TYPED, text: '只修登入頁的 bug，不要動其他檔案' })
  const done = await compact($)
  const ledger = done.messages?.[1]?.text ?? ''

  expect(ledger).toContain('只修登入頁的 bug')

  const rows = [
    { text: ledger, origin: { kind: 'unclassified' } },
    { text: '只修登入頁的 bug', origin: { kind: 'composer' } },
    // The person pasting the list's first line sees what they sent.
    { text: ledger, origin: { kind: 'composer' } },
  ] as const

  for (const surface of ['terminal', 'desktop'] as const) {
    for (const props of rows) {
      const ui = await $.ui.mount({
        plugin: 'prompt-ledger',
        surface,
        component: 'UserMessage',
        props: { ...props, isExpanded: true },
      })
      await ui.unmount()
    }
  }

  expect(seen).toHaveLength(6)
  expect(seen.filter(text => text.startsWith('Prompt ledger added after compaction'))).toHaveLength(2)
  expect(seen.filter(text => text === '只修登入頁的 bug')).toHaveLength(2)
  expect(seen.filter(text => text === ledger)).toHaveLength(2)
})

test('prompts full of emoji are cut or removed for space, never looped on', async ($, on) => {
  engine(on)

  for (let index = 0; index < 60; index += 1) {
    const many = index % 10 === 0 ? 1300 : 900
    await $.prompt.submit({ ...TYPED, text: `${index} ${'😀'.repeat(many)}` })
  }

  const listed = await run($, '')
  const count = Number(/(\d+) prompt\(s\) recorded/.exec(listed.text ?? '')?.[1])

  expect(count).toBeGreaterThan(0)
  expect(count).toBeLessThan(60)
})

for (const reply of ['I cannot help with that.', 'KEEP: the first two\n- 其餘']) {
  test(`a selector reply that is not well formed is not used: ${reply.split('\n')[0]}`, async ($, on) => {
    const { asked } = engine(on, reply)

    for (let n = 1; n <= 120; n += 1) {
      await $.prompt.submit({ ...TYPED, text: `第 ${n} 則：這是一句普通長度的指示，用來把清單撐過上限` })
    }

    const done = await compact($)
    const ledger = done.messages?.[1]?.text ?? ''

    expect(asked.some(one => one.includes('<prompts>'))).toBe(true)
    expect(ledger).not.toContain('I cannot help')
    expect(ledger).not.toContain('- 其餘')
    expect(ledger).toContain('(no digest: only the start of each')
    expect(ledger).toContain(' (verbatim)\n第 1 則：')
  })
}

const LONGER = '這是一句普通長度的指示，用來把清單撐過上限'
const type = async ($: Engine, texts: readonly string[]) => {
  for (const text of texts) {
    await $.prompt.submit({ ...TYPED, text })
  }
}

test('brief prompts in a row share one row, every word kept; /prompts lists each', async ($, on) => {
  const { asked } = engine(on)
  await type($, ['只修登入頁的 bug，不要動其他檔案', 'ok', '好', '1,2,3,4', 'Continue', '再把測試補上，其他不要動'])

  const ledger = (await compact($)).messages?.[1]?.text ?? ''

  expect(ledger).toContain('[2–5] (brief, verbatim)\nok · 好 · 1,2,3,4 · Continue')
  expect(ledger).toContain('[1] ')
  expect(ledger).toContain(' (verbatim)\n再把測試補上，其他不要動')
  expect(ledger).toContain('[6] ')
  expect(ledger).not.toContain(' (verbatim)\nok')
  expect(ledger).not.toContain('removed for space')
  expect(asked.length).toBe(0)

  const listed = (await run($, '')).text ?? ''

  expect(listed).toContain('6 prompt(s) recorded')
  expect(listed).toContain('2. ')
  expect(listed).toContain('\n   ok')
  expect(listed).toContain('\n   Continue')
  // The rules say what a shared row is.
  expect((await $.prompt.compose(COMPOSE)).sections[0]?.text).toContain('"[a–b] (brief, verbatim)"')
})

test('one brief prompt by itself keeps its own row and time', async ($, on) => {
  engine(on)
  await type($, ['只修登入頁的 bug，不要動其他檔案', '好', '再把測試補上，其他不要動'])

  const ledger = (await compact($)).messages?.[1]?.text ?? ''

  expect(ledger).toContain('[2] 2023-')
  expect(ledger).toContain(' (verbatim)\n好')
  expect(ledger).not.toContain('(brief')
})

test('what counts as brief: a word or two, not a short instruction', async ($, on) => {
  engine(on)
  const brief = ['ok', '1,2,3,4', '好', '繼續', '沒問題', '👍🏻', '第 1 個', 'sounds good']
  const not = ['只修登入頁', '不要加測試', '只修 build', 'a\nb', '/fix 42', 'thirteen char', 'a · b', `a${'\u0301'.repeat(30)}`]
  // Each one that is not brief stands between two that are: taken for brief,
  // it would join them in a shared row.
  await type($, [...brief, '這一則把兩段隔開，本身不是簡短回覆', ...not.flatMap(text => ['yes', text]), 'yes'])

  const ledger = (await compact($)).messages?.[1]?.text ?? ''

  expect(ledger).toContain(`[1–${brief.length}] (brief, verbatim)\n${brief.join(' · ')}`)
  expect(ledger.match(/\(brief, verbatim\)/g)?.length).toBe(1)
  expect(ledger.match(/ \(verbatim\)\nyes/g)?.length).toBe(not.length + 1)

  for (const text of not) {
    expect(ledger).toContain(` (verbatim)\n${text}`)
  }
})

test('a refusal inside a shared row is still there, in its place', async ($, on) => {
  engine(on)
  await type($, ['順便重構 utils 和 auth 這兩個模組', 'ok', '不要', '繼續'])

  const ledger = (await compact($)).messages?.[1]?.text ?? ''

  expect(ledger).toContain('[2–4] (brief, verbatim)\nok · 不要 · 繼續')
})

test('a long run of brief prompts does not push the list over budget', async ($, on) => {
  const { asked } = engine(on)
  await many($, 40)
  await type($, Array.from({ length: 60 }, (_, n) => (n % 2 === 0 ? 'ok' : '好')))

  const ledger = (await compact($)).messages?.[1]?.text ?? ''
  const total = Number(/about (\d+) tokens/.exec((await run($, '')).text ?? '')?.[1])

  // Sixty rows of their own would be about 780 tokens: over. One row is not.
  expect(asked.length).toBe(0)
  expect(ledger).toContain('[41–100] (brief, verbatim)\nok · 好 · ok')
  expect(ledger).toContain(' (verbatim)\n第 1 則：')
  expect(total).toBeLessThan(2000)
})

test('over budget, shared rows keep the prompts\' own numbers for the model to pick by', async ($, on) => {
  const { asked } = engine(on, 'KEEP: 62\n- 其餘的指示')
  await many($, 60)
  await type($, ['ok', '不要', '繼續'])
  await many($, 60)
  await type($, ['好', 'yes', `最後一則：${LONGER}`])

  const ledger = (await compact($)).messages?.[1]?.text ?? ''

  expect(asked.length).toBe(1)
  expect(asked[0]).toContain('[61–63] ok · 不要 · 繼續')
  expect(asked[0]).toContain('[64] 第 1 則：')
  // The one picked out of the shared row comes back as a row of its own.
  expect(ledger).toContain('[62] 2023-')
  expect(ledger).toContain(' (verbatim)\n不要')
  expect(ledger).toContain('[124–125] (brief, verbatim)\n好 · yes')
  expect(ledger).toContain(' (verbatim)\n最後一則：')
  expect(ledger).toContain('other prompt(s), not verbatim)\n- 其餘的指示')
})

test('dropped while the list is built, a shared row of two is a row of one again', async ($, on) => {
  silent(on, () => run($, 'drop 121'))
  await many($, 120)
  await type($, ['ok', '好', `最後一則：${LONGER}`])

  const ledger = (await compact($)).messages?.[1]?.text ?? ''

  expect(ledger).toContain('[121] 2023-')
  expect(ledger).toContain(' (verbatim)\n好')
  expect(ledger).not.toContain('(brief')
  expect(ledger).not.toContain('\nok')
})

test('with no digest, a shared row among the older prompts stays one line', async ($, on) => {
  silent(on)
  await many($, 60)
  await type($, Array.from({ length: 30 }, () => 'ok'))
  await many($, 34)

  const ledger = (await compact($)).messages?.[1]?.text ?? ''

  expect(ledger).toContain('(no digest: only the start of each other prompt')
  expect(ledger).toContain('\n[61–90] ok · ok · ok')
  expect(ledger).not.toContain('\n[61] ok')
  // The line before the shared row is still told.
  expect(ledger).toContain('\n[60] 第 60 則：')
})

test('with no digest, a shared row too long to tell keeps its newest prompts, and says how many are left out', async ($, on) => {
  silent(on)
  await many($, 60)
  await type($, [...Array.from({ length: 300 }, () => '沒問題'), '不要', '繼續'])
  await many($, 34)

  const ledger = (await compact($)).messages?.[1]?.text ?? ''
  const row = /\n\[(\d+)–362\] ([^\n]*)/.exec(ledger)
  const lost = Number(/; (\d+) older ones left out/.exec(ledger)?.[1])

  // The refusal near the end of the row is told, whole.
  expect(row?.[2]?.endsWith('沒問題 · 不要 · 繼續')).toBe(true)
  // What is told and what is left out add up to the older prompts.
  const first = Number(row?.[1])
  const older = Number(/\[1–(\d+)\] \(no digest/.exec(ledger)?.[1])
  const told = (ledger.match(/\n\[\d+\] 第 /g)?.length ?? 0) + (362 - first + 1)

  expect(first).toBeGreaterThan(61)
  expect(told + lost).toBe(older - 1)
})

test('a list that is one long shared row and a few prompts still gets a digest', async ($, on) => {
  const { asked } = engine(on, 'KEEP: none\n- 其餘的指示')
  await type($, Array.from({ length: 300 }, () => '沒問題'))
  await many($, 28)

  const ledger = (await compact($)).messages?.[1]?.text ?? ''

  expect(asked.length).toBe(1)
  expect(asked[0]).toContain('[1–300] 沒問題 · 沒問題')
  expect(ledger).toContain('[1–300] (digest of 300 prompt(s), not verbatim)\n- 其餘的指示')
  expect(ledger).not.toContain('(brief')
})
