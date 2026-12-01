import assert from "node:assert/strict";
import test from "node:test";

import { parseCurrentAccountUpdateBody } from "../../src/modules/auth/auth.schema.js";

test("current account update normalizes the login and theme values", () => {
  assert.deepEqual(
    parseCurrentAccountUpdateBody({
      name: " João Duarte ",
      loginIdentifier: " JOAO.DUARTE ",
      themeModePreference: "DARK",
      newPassword: "new-password-123",
    }),
    {
      name: "João Duarte",
      loginIdentifier: "joao.duarte",
      themeModePreference: "dark",
      newPassword: "new-password-123",
    },
  );
});

test("current account update rejects unknown fields and invalid theme values", () => {
  assert.throws(() => parseCurrentAccountUpdateBody({ role: "admin" }));
  assert.throws(() => parseCurrentAccountUpdateBody({ themeModePreference: "blue" }));
});
