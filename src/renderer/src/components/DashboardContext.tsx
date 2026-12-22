import { createContext, useContext, useState, type ReactNode } from 'react'
import type { SpecsInfo } from '@shared/types'

interface DashboardContextValue {
  specs: SpecsInfo | null
  setSpecs: (specs: SpecsInfo | null) => void
}

const DashboardContext = createContext<DashboardContextValue | null>(null)

export function DashboardProvider({ children }: { children: ReactNode }) {
  const [specs, setSpecs] = useState<SpecsInfo | null>(null)

  return (
    <DashboardContext.Provider value={{ specs, setSpecs }}>
      {children}
    </DashboardContext.Provider>
  )
}

export function useDashboardSpecs(): DashboardContextValue {
  const value = useContext(DashboardContext)
  if (!value) throw new Error('useDashboardSpecs must be used inside <DashboardProvider>')
  return value
}