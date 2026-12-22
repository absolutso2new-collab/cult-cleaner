export type OrbColorId =
  | 'orange'
  | 'amdRed'
  | 'intelBlue'
  | 'nvidiaGreen'
  | 'cyberpunkYellow'
  | 'amethyst'
  | 'toxicLime'
  | 'iceCyan'
  | 'neonPink'
  | 'emerald'
  | 'amberGold'
  | 'ultramarine'

export interface OrbPreset {
  id: OrbColorId
  label: string
  hex: string
  rgb: [number, number, number]
}

export const ORB_PRESETS: Record<OrbColorId, OrbPreset> = {
  orange: {
    id: 'orange',
    label: 'Культовый оранжевый',
    hex: '#FF7A00',
    rgb: [255, 122, 0]
  },
  amdRed: {
    id: 'amdRed',
    label: 'Красный',
    hex: '#ED1C24',
    rgb: [237, 28, 36]
  },
  intelBlue: {
    id: 'intelBlue',
    label: 'Синий',
    hex: '#0071C5',
    rgb: [0, 113, 197]
  },
  nvidiaGreen: {
    id: 'nvidiaGreen',
    label: 'Зелёный',
    hex: '#76B900',
    rgb: [118, 185, 0]
  },
  cyberpunkYellow: {
    id: 'cyberpunkYellow',
    label: 'Киберпанк жёлтый',
    hex: '#F2E900',
    rgb: [242, 233, 0]
  },
  amethyst: {
    id: 'amethyst',
    label: 'Аметист',
    hex: '#A855F7',
    rgb: [168, 85, 247]
  },
  toxicLime: {
    id: 'toxicLime',
    label: 'Неоновый лайм',
    hex: '#A6FF00',
    rgb: [166, 255, 0]
  },
  iceCyan: {
    id: 'iceCyan',
    label: 'Ледяной циан',
    hex: '#00E5FF',
    rgb: [0, 229, 255]
  },
  neonPink: {
    id: 'neonPink',
    label: 'Розовый неон',
    hex: '#FF2D95',
    rgb: [255, 45, 149]
  },
  emerald: {
    id: 'emerald',
    label: 'Изумруд',
    hex: '#00B377',
    rgb: [0, 179, 119]
  },
  amberGold: {
    id: 'amberGold',
    label: 'Золотой янтарь',
    hex: '#FFB300',
    rgb: [255, 179, 0]
  },
  ultramarine: {
    id: 'ultramarine',
    label: 'Глубокий ультрамарин',
    hex: '#1A2BE8',
    rgb: [26, 43, 232]
  }
}

export const ORB_COLOR_ORDER: OrbColorId[] = [
  'orange',
  'amdRed',
  'intelBlue',
  'nvidiaGreen',
  'cyberpunkYellow',
  'amethyst',
  'toxicLime',
  'iceCyan',
  'neonPink',
  'emerald',
  'amberGold',
  'ultramarine'
]

const ORB_KEY = 'cc.orbColor'

export function getOrbColorId(): OrbColorId {
  const stored = window.localStorage.getItem(ORB_KEY) as OrbColorId | null
  return stored && ORB_PRESETS[stored] ? stored : 'orange'
}

export function setOrbColorId(id: OrbColorId): void {
  window.localStorage.setItem(ORB_KEY, id)
}
