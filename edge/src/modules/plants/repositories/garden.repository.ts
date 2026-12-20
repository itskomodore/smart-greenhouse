import type { DatabaseSync } from 'node:sqlite';
import { z } from 'zod';
import { readingSchema } from '../../../contracts/runtime-telemetry.js';
import { sqliteTransaction } from '../../../infrastructure/database/sqlite.js';

const fields = z
  .object({
    name: z.string().trim().min(1).max(80),
    location: z.string().trim().max(100),
    species: z.string().trim().max(100),
    device_uid: z.string().min(1).max(64).nullable(),
  })
  .strict();
export const gardenInput = fields;
export const gardenResponse = z.object({
  plants: z.array(fields.extend({ id: z.number().int() })),
  devices: z.array(
    z.object({ uid: z.string(), last_seen: z.string().nullable(), reading: readingSchema.nullable() }),
  ),
});
type Plant = z.infer<typeof fields>;

export function createGardenRepository(db: DatabaseSync) {
  const devices = `SELECT n.device_uid AS uid, n.last_seen_at AS last_seen
    FROM nodes n WHERE n.is_active=1 AND (EXISTS (SELECT 1 FROM sensors s WHERE s.node_id=n.node_id)
    OR EXISTS (SELECT 1 FROM readings r WHERE r.node_id=n.device_uid))`;
  return {
    list() {
      const latest = db.prepare('SELECT * FROM readings WHERE node_id=? ORDER BY ts DESC,id DESC LIMIT 1');
      return {
        plants: db.prepare('SELECT * FROM garden_plants ORDER BY id').all(),
        devices: db
          .prepare(devices + ' ORDER BY uid')
          .all()
          .map((node) => ({
            ...node,
            reading: latest.get(String(node.uid)) ?? null,
          })),
      };
    },
    save(input: Plant, id?: number) {
      return sqliteTransaction(db, () => {
        const uid = input.device_uid;
        if (uid !== null) {
          if (!db.prepare(devices + ' AND n.device_uid=?').get(uid)) return 'unknown';
          if (db.prepare('SELECT 1 FROM garden_plants WHERE device_uid=? AND id<>?').get(uid, id ?? -1))
            return 'occupied';
        }
        const params = [input.name, input.location, input.species, uid];
        if (id === undefined) {
          db.prepare('INSERT INTO garden_plants(name,location,species,device_uid) VALUES (?,?,?,?)').run(
            ...params,
          );
        } else if (
          !db
            .prepare('UPDATE garden_plants SET name=?,location=?,species=?,device_uid=? WHERE id=?')
            .run(...params, id).changes
        )
          return 'missing';
        return 'ok';
      });
    },
    remove(id: number) {
      return Boolean(db.prepare('DELETE FROM garden_plants WHERE id=?').run(id).changes);
    },
  };
}
export type GardenRepository = ReturnType<typeof createGardenRepository>;
