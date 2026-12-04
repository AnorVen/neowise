import assert from "node:assert/strict";
import { once } from "node:events";
import { after, before, test } from "node:test";
import { performance } from "node:perf_hooks";
import { createAppServer } from "./server.mjs";

let server;
let baseUrl;

before(async () => {
  server = createAppServer();
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  baseUrl = `http://127.0.0.1:${server.address().port}`;
});

after(async () => {
  await new Promise((resolve, reject) => {
    server.close((error) => error ? reject(error) : resolve());
  });
});

async function post(body) {
  const response = await fetch(`${baseUrl}/api/triage`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body,
  });
  return { status: response.status, body: await response.json() };
}

test("страница доступна", async () => {
  const response = await fetch(baseUrl);
  assert.equal(response.status, 200);
  assert.match(await response.text(), /Входящие заявки/);
});

test("неизвестный маршрут возвращает 404", async () => {
  const response = await fetch(`${baseUrl}/missing`);
  assert.equal(response.status, 404);
  assert.deepEqual(await response.json(), { status: "not_found" });
});

for (const input of ["", "{", "null", "[]", "{}", '{"text":null}', '{"text":7}', '{"text":{}}', '{"text":""}', '{"text":"  \\n\\t"}']) {
  test(`неверный ввод: ${JSON.stringify(input)}`, async () => {
    assert.deepEqual(await post(input), {
      status: 400,
      body: { status: "invalid_input" },
    });
  });
}

for (const [text, topic] of [["Нужна доставка", "delivery"], ["Какая стоимость?", "pricing"], ["Здравствуйте", "other"]]) {
  test(`корректный ответ: ${topic}`, async () => {
    assert.deepEqual(await post(JSON.stringify({ text })), {
      status: 200,
      body: {
        status: "ready",
        topic,
        draft: "Спасибо за обращение. Уточним детали заявки.",
      },
    });
  });
}

for (const marker of ["[error]", "[bad-json]", "[bad-topic]", "[empty-draft]", "[bad-topic] [empty-draft]"]) {
  test(`сбой модели ${marker} требует ручного разбора`, async () => {
    assert.deepEqual(await post(JSON.stringify({ text: marker })), {
      status: 200,
      body: { status: "manual_review", topic: null, draft: null },
    });
  });
}

test("таймаут ограничивает ожидание модели, следующий запрос работает", async () => {
  const start = performance.now();
  assert.deepEqual(await post(JSON.stringify({ text: "[timeout]" })), {
    status: 200,
    body: { status: "manual_review", topic: null, draft: null },
  });
  // Допуск на HTTP и планировщик; исходная задержка имитатора составляет 1200 мс.
  assert.ok(performance.now() - start < 1000, "сервер не должен ждать исходные 1200 мс");
  assert.equal((await post(JSON.stringify({ text: "Доставка" }))).body.status, "ready");
});
