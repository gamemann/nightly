// Runs the Windows station listener (docs/station.md). Loopback unless NIGHTLY_STATION_BIND names an address.
import '../lib/env.mjs'   // first: the other modules read process.env when they load
import * as S from '../lib/store.mjs'
import { ensureCert, stationDir } from '../lib/station-store.mjs'
import { createStationServer } from '../lib/station-server.mjs'

const host = process.env.NIGHTLY_STATION_BIND || '127.0.0.1'
const port = Number(process.env.NIGHTLY_STATION_PORT || 4443)
const log = (line) => console.log(`${new Date().toISOString()} ${line}`)
const tls = ensureCert()
const server = createStationServer(S.open(), { ...tls, log })
server.listen(port, host, () => log(`station listener on https://${host}:${server.address().port} data ${stationDir()} certificate SHA-256 ${tls.fingerprint}`))
for (const sig of ['SIGTERM', 'SIGINT']) process.on(sig, () => process.exit(0))
