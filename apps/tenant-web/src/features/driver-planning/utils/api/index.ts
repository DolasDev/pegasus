import logger from '../logger'
import { notifyError, notifySuccess } from '../../components/Snackbar/notify'
import { fetchData } from './transport'
import { jumpToOrder as jumpToOrderImpl } from '../jump-to-order'
import { reshapeTrip, reshapeTripList } from './reshape-trip'
import { reshapeShipmentList } from './reshape-shipment'
import { fetchAndReshape } from './fetch-and-reshape'

/** A driver's Accept / Decline of a trip, as GET /trip-responses returns it. */
export interface TripResponseRow {
  id: string
  tripId: number
  driverId: number
  kind: 'accept' | 'decline'
  status: 'pending' | 'approved' | 'rejected' | 'superseded'
  reason: string | null
  decisionNote: string | null
  decidedAt: string | null
  createdAt: string
  /** The caller is the planner this response waits for. */
  canDecide?: boolean
}

export async function fetchHelper(name: string, ...rest: unknown[]) {
  const result = (await fetchData(name, ...rest)) as any
  if (result?.status >= 300 && result?.status < 400) {
    console.log(result.error.message)
  } else if (result?.status >= 400) {
    logger.error(result.error)
    // Preserve the API error `code` on the thrown Error so callers can branch
    // on it (e.g. the reference-data bootstrap treats MSSQL_NOT_CONFIGURED as a
    // benign "no legacy DB" state rather than a hard failure). Existing callers
    // only read `.message`, so attaching `.code` is additive.
    const err = new Error(result.error.message) as Error & { code?: string }
    if (result.error?.code) err.code = result.error.code
    throw err
  }
  if (!result) {
    throw new Error(`${name} not found`)
  }
  return result.data ? JSON.parse(JSON.stringify(result.data)) : result.data
}

export const API = {
  fetchStates: () => fetchHelper('fetchStates'),
  cancelTrip: async (tripId: string) => {
    try {
      await fetchHelper('cancelTrip', tripId)
      notifySuccess('Trip Canceled')
    } catch (e) {
      console.log(e)
      notifyError((e as any).message)
    }
  },
  // The on-prem bridge left-joins the `sales` shadow columns flat
  // (`shadow_weight`, `shadow_comments`, `operations_*`); reshape them back into
  // the nested `pegasus_shadow` object the ported components (ShipmentDetail,
  // DispatchNote, Weight) were written against. fetchAndReshape contains the
  // error→snackbar→empty-list fallback so the module doesn't error-boundary on
  // a transient bridge hiccup.
  fetchShipments: async (query: any) =>
    fetchAndReshape(fetchHelper, 'fetchShipments', [query], reshapeShipmentList, []),
  // The on-prem bridge returns trips with relations flattened into aliased
  // columns; reshape them back into the nested shape the ported components
  // (TripCard, the trip-detail Gantt, PendingTrips) were written against.
  // The Dispatch Activities board. No reshape: the handler projects an explicit
  // column list with flat aliases, so the row arrives in the shape the card
  // renders — unlike shipments/trips, which carry legacy nested relations.
  fetchActivities: (query: any, includeLocal = false) =>
    fetchHelper('fetchActivities', query, includeLocal),
  fetchTrips: async (query: any) => reshapeTripList(await fetchHelper('fetchTrips', query)),
  fetchTrip: async (tripId: number) => reshapeTrip(await fetchHelper('fetchTrip', tripId)),
  saveTrip: (trip: any) => fetchHelper('saveTrip', trip),
  updateTripSummaryInfo: (tripId: number) => fetchHelper('updateTripSummaryInfo', tripId),
  changeTripStatus: async (tripId: string, statusId: number, status: string) => {
    try {
      await fetchHelper('changeTripStatus', { tripId, statusId, status })
    } catch (e) {
      notifyError((e as any).message)
    }
  },
  // Rejected-trip snapshots — stored cloud-side in Postgres (not MSSQL). The
  // create reads the live trip server-side, so the dispatcher's pre-change
  // (old-driver) state is what gets captured. The list/detail reshape through
  // the same helpers as live trips so TripCard / the trip-detail view render
  // them unchanged.
  createRejectedTrip: (payload: {
    tripId: number
    rejections: Array<{ driverId: number; driverName?: string; reason?: string }>
  }) => fetchHelper('createRejectedTrip', payload),
  fetchRejectedTrips: async (args: { driverId?: number; originalTripId?: number }) =>
    reshapeTripList(await fetchHelper('fetchRejectedTrips', args)),
  fetchRejectedTrip: async (rejectedTripId: string) =>
    reshapeTrip(await fetchHelper('fetchRejectedTrip', rejectedTripId)),
  // Driver trip responses: a driver's provisional Accept / Decline, answered by
  // the trip's planner (apps/api handlers/longhaul-cloud/trip-responses.ts).
  // These throw; the banner shows the error itself.
  fetchTripResponses: (tripId: number): Promise<TripResponseRow[]> =>
    fetchHelper('fetchTripResponses', tripId),
  approveTripResponse: (id: string, note?: string): Promise<TripResponseRow> =>
    fetchHelper('approveTripResponse', { id, note }),
  rejectTripResponse: (id: string, note?: string): Promise<TripResponseRow> =>
    fetchHelper('rejectTripResponse', { id, note }),
  fetchDrivers: () => fetchHelper('fetchDrivers'),
  fetchTripStatuses: () => fetchHelper('fetchTripStatuses'),
  saveActivity: (activityId: string, activityData: any) =>
    fetchHelper('saveActivity', { activityId, activityData }),
  fetchUser: () => fetchHelper('fetchUser'),
  fetchVersion: async () => {
    try {
      return await fetchHelper('fetchVersion')
    } catch {
      return {
        clientVersion: '1.3.10',
        supportedVersions: [{ database_version: 'N/A', supported_client_version: '1.3.10' }],
      } //Earliest Supported Version
    }
  },
  fetchZones: () => fetchHelper('fetchZones'),
  fetchPlanners: () => fetchHelper('fetchPlanners'),
  fetchDispatchers: () => fetchHelper('fetchDispatchers'),
  saveShipmentCoverage: (shipmentCoverageDto: any) =>
    fetchHelper('saveShipmentCoverage', shipmentCoverageDto),
  createTripNote: (postBody: { tripId: string; createdBy: string; note: string }) =>
    fetchHelper('createTripNote', postBody),
  patchTripNote: (patchBody: { tripId: string; id: string; note: string }) =>
    fetchHelper('patchTripNote', patchBody),
  patchShipmentShadow: (shipmentShadowDto: any) =>
    fetchHelper('patchShipmentShadow', shipmentShadowDto),
  // Opens the order in the locally-installed Pegasus desktop app via a custom
  // URI scheme (see utils/jump-to-order.ts). Fire-and-forget; config-gated.
  // `unknown` matches jumpToOrderImpl's own signature — it only interpolates the
  // value into a URI. The old `number` was a gratuitous narrowing that a typed
  // shipment row (order_num is `string | number | null`) then failed to satisfy;
  // coercing at the call site would have silently changed what we send.
  jumpToOrder: (args: { order_num: unknown }) => jumpToOrderImpl(args),
  fetchFilterOptions: () => fetchHelper('fetchFilterOptions'),
  // Batched bootstrap reference data — one cloud request collapses what used
  // to be seven (drivers, trip-statuses, states, zones, planners, dispatchers,
  // filter-options). The thunk in redux/common fans the response back out into
  // the existing per-slice success reducers; the seven standalone methods
  // above are retained for non-bootstrap callers.
  fetchReferenceData: () => fetchHelper('fetchReferenceData'),
  saveShipmentsFilter: async (payload: any) => {
    try {
      await fetchHelper('saveShipmentsFilter', payload)
    } catch (e) {
      console.error(e)
      notifyError((e as any).message)
    }
  },
  fetchShipmentDefaultFilterForUser: (_userCode?: any) => {
    return fetchHelper('fetchShipmentDefaultFilterForUser')
  },
  fetchSavedShipmentFilters: (obj: { type: 'self' | 'public'; userCode: string }) => {
    return fetchHelper('fetchSavedShipmentFilters', obj)
  },
  setDefaultShipmentFilter: (shipmentFilterId: number) => {
    return fetchHelper('setDefaultShipmentFilter', shipmentFilterId)
  },
  deleteShipmentFilter: (shipmentFilterId: number) => {
    return fetchHelper('deleteShipmentFilter', shipmentFilterId)
  },
}
