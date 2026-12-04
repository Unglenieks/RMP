// RMP: the map's Explore pills become Radix quick searches (Daniel, 2026-12-04).
// Keys are the server's CATEGORY_OSM_FILTERS keys; car_parts, tyres, hardware and medical
// are added there by patch 0004 and answered from OpenStreetMap (Overpass).
import { Fuel, Wrench, Disc3, Hammer, Hospital, Utensils, ShoppingBasket } from 'lucide-react'
import type { PoiCategory } from '../components/Map/poiCategories'

export function rmpExploreCategories(_upstream: PoiCategory[]): PoiCategory[] {
  return [
    { key: 'fuel', labelKey: 'poi.cat.rmpFuel', Icon: Fuel, color: '#F59E0B' },
    { key: 'car_parts', labelKey: 'poi.cat.rmpParts', Icon: Wrench, color: '#1676D6' },
    { key: 'tyres', labelKey: 'poi.cat.rmpTires', Icon: Disc3, color: '#64748B' },
    { key: 'supermarket', labelKey: 'poi.cat.groceries', Icon: ShoppingBasket, color: '#0D9488' },
    { key: 'hardware', labelKey: 'poi.cat.rmpHardware', Icon: Hammer, color: '#B45309' },
    { key: 'medical', labelKey: 'poi.cat.rmpMedical', Icon: Hospital, color: '#EF4444' },
    { key: 'restaurant', labelKey: 'poi.cat.rmpFood', Icon: Utensils, color: '#EC4899' },
  ]
}
