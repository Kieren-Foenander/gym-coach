import { readdirSync, readFileSync } from "node:fs"
import { join } from "node:path"
import { DatabaseSync } from "node:sqlite"
import { expect, it } from "vitest"

/** 0023 on a database that already ran 0022 and has goals, as a preview does. */

const run = (database: DatabaseSync, wanted: (number: number) => boolean) => {
  for (const file of readdirSync("migrations").toSorted()) {
    if (wanted(Number(file.slice(0, 4)))) database.exec(readFileSync(join("migrations", file), "utf8"))
  }
}

it("gives goals set before 0023 the way they were going, and keeps the rest of them", () => {
  const database = new DatabaseSync(":memory:")

  run(database, (number) => number <= 22)
  database.exec(`
    INSERT INTO users (id, email, password_hash, display_name, created_at) VALUES ('u1', 'a@example.com', 'x', 'A', 0);
    INSERT INTO exercises (id, user_id, name) VALUES (1, 'u1', 'Squat'), (2, 'u1', 'Outdoor Run');
    INSERT INTO body_measurements (user_id, kind, value, measured_at) VALUES
      ('u1', 'weight', 70, 10), ('u1', 'weight', 90, 50), ('u1', 'weight', 60, 200), ('u1', 'waist', 90, 200), ('u1', 'waist', 70, 300);
    INSERT INTO goals (id, user_id, metric, exercise_id, distance, target, start_day, target_day, created_at) VALUES
      (1, 'u1', 'topSet', 1, NULL, 140, '2026-12-25', '2027-03-01', 100),
      (2, 'u1', 'cardioTime', 2, 5, 1500, '2026-12-25', '2027-03-01', 100),
      (3, 'u1', 'weight', NULL, NULL, 80, '2026-12-25', '2027-03-01', 100),
      (4, 'u1', 'weight', NULL, NULL, 95, '2026-12-25', '2027-03-01', 100),
      (5, 'u1', 'waist', NULL, NULL, 80, '2026-12-25', '2027-03-01', 100),
      (6, 'u1', 'hips', NULL, NULL, 100, '2026-12-25', '2027-03-01', 100);`)

  run(database, (number) => number === 23)

  expect(database.prepare("SELECT id, target, direction FROM goals ORDER BY id").all().map((row) => ({ ...row }))).toEqual([
    { id: 1, target: 140, direction: "up" },
    { id: 2, target: 1500, direction: "down" },
    { id: 3, target: 80, direction: "down" },
    { id: 4, target: 95, direction: "up" },
    { id: 5, target: 80, direction: "down" },
    { id: 6, target: 100, direction: "up" },
  ])
})
