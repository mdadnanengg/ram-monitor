export type Reading = {
  ram: number | null
  cpu: number
  peak: number | null
}

export type Program = { name: string; mb: number; count: number }

export type Details = {
  top: Program[]
  isDockerRunning: boolean
  diskFreeGb: number
  diskTotalGb: number
  totalMb: number
}

declare module 'claude-code' {
  interface PluginState {
    'ram-monitor': {
      reading: Reading | null
      details: Details | null
      limit: number | null
    }
  }
}
