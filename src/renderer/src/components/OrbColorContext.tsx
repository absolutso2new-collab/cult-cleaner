import { createContext, useCallback, useContext, useEffect, useState, type ReactNode } from 'react'
import { applyAccent } from '../lib/accent'
import {
  getOrbColorId,
  ORB_PRESETS,
  setOrbColorId,
  type OrbColorId,
  type OrbPreset
} from '../lib/orb-colors'

interface OrbColorContextValue {
  preset: OrbPreset
  setColor: (id: OrbColorId) => void
}

const OrbColorContext = createContext<OrbColorContextValue | null>(null)

export function OrbColorProvider({ children }: { children: ReactNode }) {
  const [id, setId] = useState<OrbColorId>(() => getOrbColorId())

  // Выбранный цвет и есть акцент всего интерфейса.
  useEffect(() => {
    applyAccent(ORB_PRESETS[id])
  }, [id])

  const setColor = useCallback((next: OrbColorId) => {
    setOrbColorId(next)
    setId(next)
  }, [])

  return (
    <OrbColorContext.Provider value={{ preset: ORB_PRESETS[id], setColor }}>
      {children}
    </OrbColorContext.Provider>
  )
}

export function useOrbColor(): OrbColorContextValue {
  const value = useContext(OrbColorContext)
  if (!value) throw new Error('useOrbColor must be used inside <OrbColorProvider>')
  return value
}
