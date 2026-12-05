// RMP build constants. Source link required by the AGPL (RMP is a modified version of TREK).
export const RMP_SOURCE_URL = 'https://github.com/Unglenieks/RMP'
export const RMP_UPSTREAM_URL = 'https://github.com/liketrek/TREK'
// TREK's hosted services are off for RMP (deploy/compose.yaml TREK_SERVICES=off): the client never asks
// their Valhalla relay first, so a day's route doesn't start as straight lines after a 503 (field test 2, B8).
export const RMP_TREK_SERVICES = false
