import { Migration } from '@mikro-orm/migrations'

// Only derived roads. Never part of the itinerary or needed to restore the original plan.
export class Migration20200101900010_rmp_trip_roads extends Migration {
  override name = 'Migration20200101900010_rmp_trip_roads'
  override up(): void {
    this.addSql(`create table rmp_trip_roads (
      trip_id integer not null references trips(id) on delete cascade,
      road_key text not null, payload text not null, saved_ms bigint not null,
      primary key (trip_id, road_key)
    )`)
  }
}
