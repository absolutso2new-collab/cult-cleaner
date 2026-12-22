import React from 'react'
import ReactDOM from 'react-dom/client'
import App from './App'
import { OrbColorProvider } from './components/OrbColorContext'
import { DashboardProvider } from './components/DashboardContext'
import { applyAccent } from './lib/accent'
import { applyAppearance } from './lib/appearance'
import { getOrbColorId, ORB_PRESETS } from './lib/orb-colors'
import { initWaterRipple } from './lib/water-ripple'
import './styles/index.css'

// Акцентный цвет выставляется до первой отрисовки: иначе при выбранном не оранжевом цвете интерфейс на миг мелькал оранжевым.
applyAccent(ORB_PRESETS[getOrbColorId()])
applyAppearance()
initWaterRipple()

const tree = (
  <OrbColorProvider>
    <DashboardProvider>
      <App />
    </DashboardProvider>
  </OrbColorProvider>
)

// StrictMode только в режиме разработки: он намеренно запускает эффекты дважды, чтобы находить ошибки.
ReactDOM.createRoot(document.getElementById('root') as HTMLElement).render(
  import.meta.env.PROD ? tree : <React.StrictMode>{tree}</React.StrictMode>
)
