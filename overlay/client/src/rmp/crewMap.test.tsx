import type { ReactNode } from 'react'
import { it, vi, expect } from 'vitest'
import { render, screen, fireEvent } from '../../tests/helpers/render'
import SharedTripPage from '../pages/SharedTripPage'

const state = vi.hoisted(() => ({ tab:'plan', day:null as number|null, allowed:true }))
const track = [[45.1,-84.1],[45.2,-84.2]]
const places = [{id:1,name:'Park',lat:45,lng:-84},{id:2,name:'Stage',lat:45.1,lng:-84.1,route_geometry:JSON.stringify(track)}]
const routed = [[45,-84],[45.04,-84.08],[45.1,-84.1]]
vi.mock('../pages/sharedTrip/useSharedTrip', () => ({
  useSharedTrip: () => ({
    activeTab:state.tab,setActiveTab:(tab:string)=>{state.tab=tab},selectedDay:state.day,collapsedDays:new Set(),
    data:{trip:{id:1,title:'Rally'},permissions:{share_map:state.allowed},places,days:[{id:7,day_number:1},{id:8,day_number:2}],
      assignments:{7:places.map(place=>({id:place.id,place}))},rmp_roads:[
        {day:7,path:routed,routed:true},{day:8,path:[[45,-84],[45.2,-84.2]],routed:false},
      ]},
  }),
}))
vi.mock('../components/Map/VectorBasemap',()=>({default:()=>null}))
vi.mock('react-leaflet-cluster',()=>({default:({children}:{children:ReactNode})=><>{children}</>}))
vi.mock('react-leaflet',()=>({
  MapContainer:({children}:{children:ReactNode})=><div data-testid="map">{children}</div>,
  TileLayer:()=>null, Marker:()=>null, Tooltip:()=>null, useMap:()=>({ fitBounds:vi.fn(),on:vi.fn(),off:vi.fn() }),
  Polyline:({positions,pathOptions}:{positions:unknown,pathOptions:{dashArray?:string}})=>
    <div data-testid={pathOptions.dashArray?'dashed':'solid'}>{JSON.stringify(positions)}</div>,
}))

it('has a dedicated crew Map with authorized roads, distinct tracks and estimates, day selection and a hard permission gate', () => {
  const network = vi.spyOn(globalThis,'fetch').mockRejectedValue(new Error('no network'))
  try {
    const view = render(<SharedTripPage/>)
    fireEvent.click(screen.getByText('Map'))
    expect(state.tab).toBe('map')
    view.rerender(<SharedTripPage/>)
    expect(screen.getByRole('region',{name:'Crew map'})).toBeTruthy()
    expect(screen.getAllByTestId('solid').map(el=>el.textContent)).toEqual([JSON.stringify([routed]),JSON.stringify(track)])
    expect(screen.getByTestId('dashed')).toBeTruthy()
    expect(screen.getByText(/Road unavailable/)).toBeTruthy()
    state.day=7
    view.rerender(<SharedTripPage/>)
    expect(screen.queryByTestId('dashed')).toBeNull()
    expect(screen.getAllByTestId('solid')).toHaveLength(2)
    state.allowed=false
    view.rerender(<SharedTripPage/>)
    expect(screen.queryByTestId('map')).toBeNull()
    expect(screen.queryByText('Map')).toBeNull()
    expect(network).not.toHaveBeenCalled()
  } finally { network.mockRestore() }
})
