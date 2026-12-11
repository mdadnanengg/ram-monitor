import { expect, test } from 'claude-code/testing'
import type { On } from 'claude-code'

import type { Details, Reading } from '../types'

const RAN = {
  exitCode: 0,
  stderr: '',
  isStdoutTruncated: false,
  isStderrTruncated: false,
}

// What the PowerShell script prints: each program with the description
// Windows holds for it, which some have none of.
const PRINTED = {
  top: [
    { name: 'chrome', label: 'Google Chrome', mb: 2100, count: 24 },
    { name: 'svchost', label: 'Host Process for Windows Services', mb: 1100, count: 88 },
    { name: 'node', label: null, mb: 900, count: 1 },
    { name: 'vmmemWSL', label: null, mb: 800, count: 1 },
  ],
  isDockerRunning: true,
  diskFreeGb: 120,
  diskTotalGb: 480,
  totalMb: 16000,
}
const DETAILS: Details = {
  top: [
    { name: 'Google Chrome', mb: 2100, count: 24 },
    { name: 'node', mb: 900, count: 1 },
  ],
  isDockerRunning: true,
  diskFreeGb: 120,
  diskTotalGb: 480,
  totalMb: 16000,
}

// Stands for the computer: 16000 MB in all and 12 processors, `freeMb` free, `running`
// test runs already going (a test may change it later), and `rows` readings
// from typeperf before it falls silent.
const computer = (
  on: On,
  // `freeLaterMb` is what is free from the second reading on.
  {
    freeMb = 12000,
    freeLaterMb,
    running = 0,
    rows = 1,
  }: { freeMb?: number; freeLaterMb?: number; running?: number; rows?: number } = {},
) => {
  const pc = {
    toasts: [] as string[],
    running,
    detailReads: 0,
    // What the mod's store holds: the guard's limit as chosen in the panel.
    // A test of the off state clears it.
    kept: 85 as unknown,
    // Where a test sets it, what the store holds from its second read on:
    // a choice made while the session runs.
    keptLater: undefined as unknown,
    storeReads: 0,
    // True once the mod has taken every reading there is.
    isFeedDone: false,
    // The test sizes the mod's store holds, by their key.
    sizes: {} as Record<string, unknown>,
    // How often the mod looked for a test run already going.
    runChecks: 0,
    // How often the mod ran its stop script, and what that script answers:
    // the command it stopped, or nothing.
    stops: 0,
    stopScripts: [] as string[],
    heavy: undefined as { name: string; mb: number } | undefined,
    // Where a test sets them: a command runs until `hold` resolves, and the
    // readings after the first wait for `feedGate`.
    hold: undefined as Promise<void> | undefined,
    // Where a test sets it, the stop script answers only once this resolves.
    stopGate: undefined as Promise<void> | undefined,
    feedGate: undefined as Promise<void> | undefined,
    opened: [] as { id: string; placement?: string }[],
    closed: 0,
    isPanelShown: false,
  }

  on('session.start', (_, e) => ({ cwd: e.cwd }))
  on('tool.call', async () => {
    await pc.hold

    return { result: {} }
  })
  on('turn.complete', (_, e) => ({ text: e.answer }))
  on('command.register', () => ({ value: { command: 'ram' } }))
  on('ui.open', (_, e) => {
    pc.opened.push(e)
    pc.isPanelShown = true

    return { value: { isPlaced: true } }
  })
  on('ui.close', () => {
    pc.closed += 1
    pc.isPanelShown = false

    return { value: undefined }
  })
  on('ui.panes', () => ({
    value: pc.isPanelShown
      ? [
          {
            id: 'ram-monitor',
            title: 'RAM monitor',
            isShown: true,
            isFocused: false,
            isPlaced: true,
          },
        ]
      : [],
  }))
  on('store.get', (_, e) => {
    if (e.key !== 'ramLimit') {
      return { value: pc.sizes[e.key] }
    }

    pc.storeReads += 1

    return {
      value:
        pc.storeReads > 1 && pc.keptLater !== undefined ? pc.keptLater : pc.kept,
    }
  })
  on('store.set', (_, e) => {
    if (e.key === 'ramLimit') {
      pc.kept = e.value
    } else {
      pc.sizes[e.key] = e.value
    }

    return { value: undefined }
  })
  on('ui.toast', (_, e) => {
    pc.toasts.push(e.text)

    return { value: undefined }
  })
  on('process.run', async (_, e) => {
    const script = e.argv.join(' ')
    const isStop = script.includes('taskkill')
    const isRunCheck = !isStop && script.includes('Win32_Process')

    if (isStop) {
      pc.stops += 1
      pc.stopScripts.push(script)
      await pc.stopGate
    } else if (isRunCheck) {
      pc.runChecks += 1
    } else if (script.includes('ConvertTo-Json')) {
      pc.detailReads += 1
    }

    return {
      value: {
        ...RAN,
        stdout: isStop
          ? pc.heavy === undefined
            ? ''
            : `${JSON.stringify(pc.heavy)}\r\n`
          : isRunCheck
            ? `${pc.running}\r\n`
            : script.includes('ConvertTo-Json')
              ? `${JSON.stringify(PRINTED)}\r\n`
              : `${16000 * 1_048_576}\r\n12\r\n`,
      },
    }
  })
  on('process.spawn', async function* () {
    // The pieces as typeperf really writes them: the line break comes first,
    // and a row arrives in two pieces.
    yield { stream: 'stdout' as const, text: '\r\n"(PDH-CSV 4.0)"' }
    yield {
      stream: 'stdout' as const,
      text: ',"\\\\PC\\Memory\\Available MBytes","\\\\PC\\Processor(_Total)\\% Processor Time"',
    }

    for (let row = 0; row < rows; row++) {
      if (row === 1) {
        await pc.feedGate
      }

      yield {
        stream: 'stdout' as const,
        text: `\r\n"12/10/2026 20:53:3${row}.091"`,
      }
      yield {
        stream: 'stdout' as const,
        text: `,"${row === 0 ? freeMb : (freeLaterMb ?? freeMb)}.000000","17.280085"`,
      }
    }

    pc.isFeedDone = true
    // typeperf keeps running for the session's life.
    await new Promise(() => {})

    return { value: { code: 0, signal: null } }
  })

  return pc
}

// What the mod stored, for a drawing test with no session: the stand-in for
// typeperf never ends, and a mounted drawing waits on such work.
const stored = (on: On, reading: Reading | null, details: Details | null) => {
  on('state.get', (_, e) => ({
    value: {
      value: e.key === 'reading' ? reading : e.key === 'details' ? details : null,
      version: 1,
    },
  }))
  // A write is taken and dropped: the drawing keeps what was stored.
  on('state.set', () => ({ value: { isSet: true, version: 1 } }))
}

const START = { cwd: '/', surface: 'terminal', isInteractive: true } as const
const RAM = {
  command: 'ram',
  args: '',
  origin: { kind: 'composer' },
  presentation: { isFullscreen: false, columns: 80 },
} as const
const CARD = {
  plugin: 'ram-monitor',
  component: 'Pane',
  requestId: 'ram-monitor',
  props: {
    title: 'RAM monitor',
    isFocused: false,
    bodyColumns: 40,
    placement: 'dock',
    scroll: { offset: 0, bodyRows: 20 },
    view: {},
  },
} as const

// Work the mod leaves running unawaited: wait until it has shown something.
const until = async (isThere: () => boolean) => {
  for (let i = 0; i < 1000 && !isThere(); i++) {
    await Promise.resolve()
  }
}

test('a Jest run with no worker limit is refused; an install is not', async ($, on) => {
  computer(on)

  for (const tool of ['Bash', 'PowerShell'] as const) {
    const refused = await $.tool.call({ tool, command: 'cd app && npx jest src' })
    // With no reading yet the guard cannot say how many fit, and names two.
    expect(refused.deny).toMatch(/Add --maxWorkers=2 /)
  }

  // A runner's name inside a search pattern is not a test run.
  const search = await $.tool.call({
    tool: 'PowerShell',
    command: "Get-Process | Where-Object { $_.Name -match 'node|jest-worker' }",
  })
  expect(search.deny).toBeUndefined()

  const install = await $.tool.call({ tool: 'Bash', command: 'npm install -D vitest' })
  expect(install.deny).toBeUndefined()

  const limited = await $.tool.call({ tool: 'Bash', command: 'npx vitest run --maxWorkers=50%' })
  expect(limited.deny).toBeUndefined()
})

test('a test run is refused while another one is going', async ($, on) => {
  computer(on, { running: 2 })

  const refused = await $.tool.call({ tool: 'Bash', command: 'npm test' })
  expect(refused.deny).toMatch(/another test run/)

  const other = await $.tool.call({ tool: 'Bash', command: 'npm run build' })
  expect(other.deny).toBeUndefined()
})

test('high memory warns and refuses a test run', async ($, on) => {
  const pc = computer(on, { freeMb: 960 })

  await $.session.start(START)
  await until(() => pc.toasts.length >= 1)

  expect(pc.toasts[0]).toMatch(/Memory is at 94% \(limit 85%\)/)

  const refused = await $.tool.call({ tool: 'Bash', command: 'npm test' })
  expect(refused.deny).toMatch(/memory is at 94%/)
})

test('until a limit is chosen the mod only shows: no warning, and nothing is refused', async ($, on) => {
  const pc = computer(on, { freeMb: 960, running: 2 })

  pc.kept = undefined
  await $.session.start(START)

  let ran = await $.command.run(RAM)

  for (let i = 0; i < 100 && !/RAM 94%/.test(ran.text ?? ''); i++) {
    ran = await $.command.run(RAM)
  }

  // Memory is at 94%, two test runs are going and this one has no worker limit.
  const call = await $.tool.call({ tool: 'Bash', command: 'npx jest' })
  expect(call.deny).toBeUndefined()

  // Off, pressed after a limit was on, is kept as 0 and means the same.
  pc.kept = 0
  const again = await $.tool.call({ tool: 'Bash', command: 'npx jest' })
  expect(again.deny).toBeUndefined()
  expect(pc.toasts).toEqual([])
})

test('a test runner still alive after the turn is reported, once', async ($, on) => {
  const pc = computer(on)
  const END = {
    answer: 'done',
    durationMs: 1,
    isAborted: false,
    turnId: 't1',
    reason: 'answer',
  } as const

  // A turn that ran no test says nothing, whatever is running.
  pc.running = 1
  await $.turn.complete(END)
  await until(() => pc.toasts.length > 0)
  expect(pc.toasts).toEqual([])

  pc.running = 0
  await $.tool.call({ tool: 'Bash', command: 'npm test' })
  pc.running = 1
  await $.turn.complete(END)
  await until(() => pc.toasts.length > 0)
  expect(pc.toasts).toEqual(['1 test process is still running after this turn.'])

  await $.turn.complete(END)
  await until(() => pc.toasts.length > 1)
  expect(pc.toasts.length).toBe(1)
})

test('/ram opens the panel beside the conversation and answers with one line', async ($, on) => {
  const pc = computer(on, { freeMb: 8000 })

  await $.session.start(START)

  // The first reading arrives a moment after the session starts.
  let ran = await $.command.run(RAM)

  for (let i = 0; i < 100 && !/RAM 50%/.test(ran.text ?? ''); i++) {
    ran = await $.command.run(RAM)
  }

  expect(ran.text).toBe('RAM 50% (session peak 50%) · CPU 17%')
  // No placement asked for: the panel docks beside the conversation.
  expect(pc.opened[0]).toEqual({ id: 'ram-monitor', title: 'RAM monitor' })
})

test('the reading is a button under the prompt: a press opens the panel, the next closes it', async ($, on) => {
  const pc = computer(on)
  stored(on, { ram: 69, cpu: 14, peak: 70 }, null)

  for (const surface of ['terminal', 'desktop'] as const) {
    const ui = await $.ui.mount({
      plugin: 'ram-monitor',
      component: 'SessionMode',
      props: { modes: [] },
      surface,
    })
    const before = pc.opened.length

    expect((await ui.find({ type: 'Button', key: 'ram' }))?.text).toBe('RAM 69%')

    await ui.press({ key: 'ram' })
    expect(pc.opened.length).toBe(before + 1)

    const closed = pc.closed
    await ui.press({ key: 'ram' })
    expect(pc.closed).toBe(closed + 1)
    await ui.unmount()
  }
})

test('with no reading there is no button', async ($, on) => {
  computer(on)
  stored(on, null, null)

  const ui = await $.ui.mount({
    plugin: 'ram-monitor',
    component: 'SessionMode',
    props: { modes: [] },
    surface: 'desktop',
  })
  expect(await ui.find({ type: 'Button', key: 'ram' })).toBeUndefined()
  await ui.unmount()
})

test('the panel draws the meters, Docker and the programs on every surface', async ($, on) => {
  computer(on)
  stored(on, { ram: 88, cpu: 14, peak: 90 }, DETAILS)

  // The guard is on at 85% for this drawing: pressed, as its user would.
  const first = await $.ui.mount({ ...CARD, surface: 'desktop' })
  await first.press({ key: 'limit-85' })
  await first.unmount()

  for (const surface of ['terminal', 'desktop', 'vscode', 'mobile'] as const) {
    const ui = await $.ui.mount({ ...CARD, surface })
    const texts = (await ui.findAll({ type: 'Text' })).map(one => one.text)
    const isLine = (text: string) => /^\u2501+$/.test(text)

    expect(texts.filter(text => !isLine(text))).toEqual([
      'Memory',
      'peak 90% · limit 85%',
      '88%',
      'CPU',
      '14%',
      'Disk',
      '120 GB free of 480 GB',
      '75%',
      'Docker',
      'Running',
      'Heaviest programs',
      'Google Chrome (24)',
      '2100 MB',
      'node',
      '900 MB',
      'Memory guard',
      "On at 85%: over that, Claude's heavy commands are refused, and its heaviest one is stopped after 15 seconds.",
    ])

    const drawings = await ui.findAll({ type: 'Svg' })

    if (surface === 'terminal') {
      // No drawings there: each bar is its filled part then the rest, 40 cells.
      expect(drawings).toEqual([])
      expect(texts.filter(isLine).map(text => text.length)).toEqual([
        35, 5, // memory 88%
        6, 34, // CPU 14%
        30, 10, // disk 75%
        5, 35, // chrome, 13% of memory
        2, 38, // node, 6%
      ])
    } else {
      // One drawing a bar, filled to its value: red at the limit, else blue.
      const fills = drawings.map(one =>
        /<rect width="(\d+)" height="4" fill="(#\w+)"\/><\/svg>$/
          .exec((one.props as { source: string }).source)
          ?.slice(1)
          .join(' '),
      )

      expect(fills).toEqual([
        '88 #ef4444',
        '14 #3b82f6',
        '75 #3b82f6',
        '13 #3b82f6',
        '6 #3b82f6',
      ])
    }

    // The limit in force is the marked one.
    expect(
      (await ui.findAll({ type: 'Button' })).map(
        one => `${one.text} ${(one.props as { variant?: string }).variant}`,
      ),
    ).toEqual([
      'Off secondary',
      '70% secondary',
      '80% secondary',
      '85% primary',
      '90% secondary',
    ])
    await ui.unmount()
  }
})

test('before anything is read the panel says so', async ($, on) => {
  computer(on)
  stored(on, null, null)

  const ui = await $.ui.mount({ ...CARD, surface: 'desktop' })
  const texts = (await ui.findAll({ type: 'Text' })).map(one => one.text)

  // The guard can be chosen before anything is read, and says what it is.
  expect(texts).toEqual([
    'No reading yet.',
    'Reading disk and programs…',
    'Memory guard',
    'Off: ram-monitor only shows memory. Nothing is refused or stopped.',
  ])
  await ui.unmount()
})

test('the details are read at the start, and every sixth reading while the panel is open', async ($, on) => {
  const pc = computer(on, { rows: 6 })

  pc.isPanelShown = true
  await $.session.start(START)
  await until(() => pc.detailReads >= 2)
  expect(pc.detailReads).toBe(2)
})

test('with the panel closed the details are read once, at the start', async ($, on) => {
  const pc = computer(on, { rows: 6 })

  await $.session.start(START)
  await until(() => pc.detailReads >= 2)
  expect(pc.detailReads).toBe(1)
})

test('a program is listed under the name Windows gives it', async ($, on) => {
  computer(on)

  const kept: Details[] = []

  on('state.get', () => ({ value: { value: null, version: 1 } }))
  on('state.set', (_, e) => {
    if (e.key === 'details' && e.value !== null) {
      kept.push(e.value as Details)
    }

    return { value: { isSet: true, version: 1 } }
  })

  await $.command.run(RAM)
  await until(() => kept.length > 0)

  // Windows' description, the mod's own names for svchost and the WSL
  // virtual machine, and the bare name where Windows has none.
  expect(kept[0]?.top.map(program => program.name)).toEqual([
    'Google Chrome',
    'Windows services',
    'node',
    'Virtual machine (WSL, Docker)',
  ])
})

test('a run that asks for more workers than fit in memory is refused, with the number that fits', async ($, on) => {
  computer(on)

  await $.session.start(START)

  // The first reading arrives a moment after the session starts.
  let ran = await $.command.run(RAM)

  for (let i = 0; i < 100 && !/RAM 25%/.test(ran.text ?? ''); i++) {
    ran = await $.command.run(RAM)
  }

  // 4000 of 16000 MB are used. Under the 85% limit (13600 MB) that leaves
  // 9600 MB: four workers of 2000 MB. Half of 12 processors is six.
  const half = await $.tool.call({ tool: 'Bash', command: 'npx jest --maxWorkers=50% src' })
  expect(half.deny).toMatch(/6 test workers do not fit.*--maxWorkers=4\./)

  const bare = await $.tool.call({ tool: 'Bash', command: 'npx vitest run' })
  expect(bare.deny).toMatch(/Add --maxWorkers=4 /)

  const four = await $.tool.call({ tool: 'Bash', command: 'npx jest --maxWorkers=4 src' })
  expect(four.deny).toBeUndefined()
})

test('with little memory left one worker still fits', async ($, on) => {
  computer(on, { freeMb: 3000 })

  await $.session.start(START)

  let ran = await $.command.run(RAM)

  for (let i = 0; i < 100 && !/RAM 81%/.test(ran.text ?? ''); i++) {
    ran = await $.command.run(RAM)
  }

  // 13000 MB used, 600 MB under the limit: less than one worker, so one.
  const two = await $.tool.call({ tool: 'Bash', command: 'npx jest --maxWorkers=2' })
  expect(two.deny).toMatch(/2 test workers do not fit.*--maxWorkers=1 \(or --runInBand\)\./)

  const one = await $.tool.call({ tool: 'Bash', command: 'npx jest --runInBand' })
  expect(one.deny).toBeUndefined()
})

test('the panel turns the guard on at the limit pressed, and off again', async ($, on) => {
  const pc = computer(on)
  stored(on, { ram: 88, cpu: 14, peak: 90 }, null)
  pc.kept = undefined

  // What the panel says of the guard: the memory row's note, the marked
  // button and the line under the buttons.
  const drawn = async () => {
    const ui = await $.ui.mount({ ...CARD, surface: 'desktop' })
    const texts = (await ui.findAll({ type: 'Text' })).map(one => one.text)
    const marked = (await ui.findAll({ type: 'Button' })).find(
      one => (one.props as { variant?: string }).variant === 'primary',
    )?.text

    return { ui, said: [texts[1], marked, texts[texts.length - 1]] }
  }

  const off = await drawn()
  expect(off.said).toEqual(['peak 90%', 'Off', 'Off: ram-monitor only shows memory. Nothing is refused or stopped.'])
  await off.ui.press({ key: 'limit-70' })
  expect(pc.kept).toBe(70)
  await off.ui.unmount()

  const at70 = await drawn()
  expect(at70.said).toEqual([
    'peak 90% · limit 70%',
    '70%',
    "On at 70%: over that, Claude's heavy commands are refused, and its heaviest one is stopped after 15 seconds.",
  ])
  await at70.ui.press({ key: 'limit-off' })
  expect(pc.kept).toBe(0)
  await at70.ui.unmount()

  const back = await drawn()
  expect(back.said[1]).toBe('Off')
  await back.ui.unmount()
})

test('the limit chosen is the one the warning and the guard use', async ($, on) => {
  const pc = computer(on, { freeMb: 4000 })

  // 75% is used: over a limit of 70%.
  pc.kept = 70
  await $.session.start(START)
  await until(() => pc.toasts.length >= 1)

  expect(pc.toasts[0]).toMatch(/Memory is at 75% \(limit 70%\)/)

  const refused = await $.tool.call({ tool: 'Bash', command: 'npm test' })
  expect(refused.deny).toMatch(/memory is at 75% \(limit 70%\)/)
})

test('a limit chosen while the session runs turns the warning on, once', async ($, on) => {
  // Memory is at 94% through 13 readings. The guard is off at the start; the
  // store holds 85% when it is read again, at the sixth reading.
  const pc = computer(on, { freeMb: 960, rows: 13 })

  pc.kept = undefined
  pc.keptLater = 85
  await $.session.start(START)

  // Thirteen readings take longer than one wait allows.
  for (let i = 0; i < 20 && !pc.isFeedDone; i++) {
    await until(() => pc.isFeedDone)
  }

  // The readings came at once, not 5 seconds apart: let the last of them be
  // stored before the session ends.
  await until(() => false)

  expect(pc.isFeedDone).toBe(true)
  expect(pc.toasts.filter(text => /^Memory is at/.test(text)).length).toBe(1)
  // Nothing of this session's was there to stop, and that is said once too.
  expect(pc.toasts.filter(text => /nothing Claude started/.test(text)).length).toBe(1)
  expect(pc.toasts[0]).toMatch(/Memory is at 94% \(limit 85%\)/)
})

// Waits for the first reading, which arrives a moment after the session starts.
const firstReading = async (
  $: { command: { run: (input: typeof RAM) => Promise<{ text?: string }> } },
  percent: number,
) => {
  for (let i = 0; i < 100; i++) {
    if ((await $.command.run(RAM)).text?.startsWith(`RAM ${percent}%`)) {
      return
    }
  }
}

// Waits until the mod has taken every reading and stored the last of them.
const allReadings = async (pc: { isFeedDone: boolean }) => {
  for (let i = 0; i < 20 && !pc.isFeedDone; i++) {
    await until(() => pc.isFeedDone)
  }

  await until(() => false)
}

test('over the limit, builds and other heavy commands are refused; light ones run', async ($, on) => {
  computer(on, { freeMb: 960 })

  await $.session.start(START)
  await firstReading($, 94)

  for (const command of [
    'npm run build',
    'pnpm install',
    'npx tsc --noEmit',
    'docker compose up -d',
    'cd web && NODE_ENV=production npm run build',
    'CI=1 npm test',
  ]) {
    const refused = await $.tool.call({ tool: 'Bash', command })
    expect(refused.deny).toMatch(/memory is at 94% \(limit 85%\)\. Do not start (this|a test run) now/)
  }

  // A command that only mentions a build or a test is not one.
  for (const command of [
    'git status',
    'npm view react version',
    'ls node_modules/next',
    'echo npm run build',
    'git commit -m "fix the npm install step and npm test"',
  ]) {
    const ran = await $.tool.call({ tool: 'Bash', command })
    expect(ran.deny).toBeUndefined()
  }
})

test('memory over the limit for three readings stops the heaviest command, and that command is told', async ($, on) => {
  const pc = computer(on, { freeMb: 960, rows: 4 })
  let release = () => {}
  let finishStop = () => {}

  pc.hold = new Promise<void>(resolve => {
    release = resolve
  })
  pc.stopGate = new Promise<void>(resolve => {
    finishStop = resolve
  })
  pc.heavy = { name: 'node', mb: 3500 }

  // Started before the first reading, so nothing refuses it. It is still
  // running while memory stays at 94%, over the limit of 85%.
  const call = $.tool.call({ tool: 'Bash', command: 'node scripts/heavy.js' })

  await $.session.start(START)
  await allReadings(pc)

  // Four readings: stopped at the third, and not again at the fourth.
  expect(pc.stops).toBe(1)
  // 15040 MB are in use and the limit is 13600 MB. The script is told that
  // the session's commands must hold those 1440 MB for a stop to help.
  expect(pc.stopScripts[0]).toMatch(/\$sum -lt 1440\b/)

  // As on a real computer: the command ends the moment it is stopped, and
  // the stop script says what it stopped a moment later.
  release()
  await until(() => false)
  finishStop()

  const out = await call
  expect(pc.toasts[1]).toMatch(/stopped Claude's heaviest command \(node, 3500 MB\)/)
  expect(out.deny).toBeUndefined()
  expect(out.context?.join(' ')).toMatch(/ram-monitor stopped a command of this session.*85% limit.*node, 3500 MB/)
})

test('a test size measured in this folder decides what fits', async ($, on) => {
  const pc = computer(on)

  await $.session.start(START)
  await firstReading($, 25)

  // 4000 of 16000 MB are used: 9600 MB are left under the limit of 85%.
  pc.sizes['size:/'] = 3000
  const four = await $.tool.call({ tool: 'Bash', command: 'npx jest --maxWorkers=4' })
  expect(four.deny).toMatch(/4 test workers do not fit.*about 3000 MB a worker.*--maxWorkers=3\./)

  // A measured size can say that not even one worker fits, which an assumed
  // size never does.
  pc.sizes['size:/'] = 12000
  const none = await $.tool.call({ tool: 'Bash', command: 'npm test' })
  expect(none.deny).toMatch(/does not fit in memory now.*12000 MB a worker, and 9600 MB are left under the 85% limit/)
})

test('a test run of 15 seconds or more teaches the size for its folder', async ($, on) => {
  // 4000 MB are in use at the first reading and 8000 MB in the four after it.
  const pc = computer(on, { rows: 5, freeLaterMb: 8000 })
  let openFeed = () => {}
  let release = () => {}

  pc.feedGate = new Promise<void>(resolve => {
    openFeed = resolve
  })
  pc.hold = new Promise<void>(resolve => {
    release = resolve
  })

  await $.session.start(START)
  await firstReading($, 25)

  const call = $.tool.call({ tool: 'Bash', command: 'npx jest --maxWorkers=2' })

  // Once the guard has let the run start, the later readings come.
  await until(() => pc.runChecks >= 1)
  await until(() => false)
  openFeed()
  await allReadings(pc)
  release()
  await call
  await until(() => pc.sizes['size:/'] !== undefined)

  // It grew by 4000 MB on two workers.
  expect(pc.sizes['size:/']).toBe(2000)
})
