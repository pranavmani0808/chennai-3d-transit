import assert from "node:assert/strict";
import test from "node:test";
import { BoxGeometry, Group, InstancedMesh, Matrix4, MeshBasicMaterial } from "three";
import { Crowds, horizon } from "../src/street/crowd.ts";

test("only what can be on the screen is drawn, and it comes back when the view does", () => {
  const mesh = new InstancedMesh(new BoxGeometry(), new MeshBasicMaterial(), 100);
  for (let i = 0; i < 100; i++) mesh.setMatrixAt(i, new Matrix4().makeTranslation(i * 100, 0, 0));
  const crowds = new Crowds(new Group().add(mesh));
  const seen = () => Array.from({ length: mesh.count }, (_, i) => mesh.instanceMatrix.array[i * 16 + 12]);
  crowds.update(0, 0, 1000);
  assert.ok(seen().includes(1000) && !seen().includes(5000));
  crowds.update(5000, 0, 1000);
  assert.ok(seen().includes(4000) && seen().includes(6000) && !seen().includes(0));
  for (let x = 5000; x <= 9000; x += 7) {
    crowds.update(x, 0, 1000);
    for (let i = 0; i < 100; i++) if (Math.abs(i * 100 - x) <= 1000) assert.ok(seen().includes(i * 100), `${i * 100} from ${x}`);
  }
  crowds.update(5000, 0, 20_000);
  assert.equal(mesh.count, 100);
});

test("the horizon is as far as the top of the screen", () => {
  assert.ok(Math.abs(horizon(100, 0, Math.PI / 2, 0.001) - 300) < 1);
  assert.ok(horizon(100, 1.1, 0.64, 0.5) > 600);
});
