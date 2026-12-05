import { engineDdl } from '../migration-utils';
import { Migration } from '@mikro-orm/migrations';

/**
 * RMP: a place-less row on a day (a call time, "Tow crew leaves 05:45") names the people it is for, as a place row
 * does with its participants. Until now the people sat in the note's text as a "[Tow crew]" tag that could not
 * follow a roster change (Panel FT2 F5). `day_notes.rmp_people` holds a JSON array of the trip members' user ids;
 * empty for every existing note, so nothing changes until a note is given people.
 *
 * The number is far after upstream's so an upstream migration never sorts after it by accident; the migrator
 * runs every unexecuted file whatever its number.
 */
export class Migration20200101900000_rmp_a_note_names_its_people extends Migration {
  override name = 'Migration20200101900000_rmp_a_note_names_its_people';

  override up(): void {
    engineDdl(this, {
      sqlite: ['ALTER TABLE day_notes ADD COLUMN rmp_people TEXT'],
      postgres: ['alter table "day_notes" add column "rmp_people" text null'],
    });
  }
}
