import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { test } from "node:test";
import { runInNewContext } from "node:vm";

const html = await readFile(new URL("./index.html", import.meta.url), "utf8");
const script = html.match(/<script type="module">([\s\S]*?)<\/script>/)[1];

function page(fetch) {
  const elements = new Map();
  for (const selector of ["form", "#message", "#status", "#result", "#topic", "#draft"]) {
    elements.set(selector, {
      value: "",
      textContent: "",
      hidden: selector === "#result",
      listeners: {},
      addEventListener(event, handler) { this.listeners[event] = handler; },
    });
  }
  runInNewContext(script, {
    document: { querySelector: (selector) => elements.get(selector) },
    fetch,
    AbortController,
  });
  return {
    get: (selector) => elements.get(selector),
    submit(text) {
      elements.get("#message").value = text;
      return elements.get("form").listeners.submit({ preventDefault() {} });
    },
    edit(text) {
      elements.get("#message").value = text;
      elements.get("#message").listeners.input();
    },
  };
}

function reply(body, status = 200) {
  return { ok: status >= 200 && status < 300, status, json: async () => body };
}

function deferred() {
  let resolve;
  let reject;
  const promise = new Promise((yes, no) => { resolve = yes; reject = no; });
  return { promise, resolve, reject };
}

test("пустой ввод очищает результат и не вызывает API", async () => {
  let calls = 0;
  const ui = page(async () => { calls += 1; });
  ui.get("#draft").textContent = "Старый ответ";
  await ui.submit(" \n\t");
  assert.equal(calls, 0);
  assert.equal(ui.get("#draft").textContent, "");
  assert.match(ui.get("#status").textContent, /Введите текст/);
});

test("успех показывает тему и черновик, ручной разбор очищает оба", async () => {
  let count = 0;
  const ui = page(async () => reply(++count === 1
    ? { status: "ready", topic: "delivery", draft: "Свежий ответ" }
    : { status: "manual_review", topic: null, draft: null }));
  await ui.submit("Доставка");
  assert.equal(ui.get("#topic").textContent, "Доставка");
  assert.equal(ui.get("#draft").textContent, "Свежий ответ");
  assert.equal(ui.get("#result").hidden, false);
  await ui.submit("[error]");
  assert.equal(ui.get("#topic").textContent, "");
  assert.equal(ui.get("#draft").textContent, "");
  assert.equal(ui.get("#result").hidden, true);
  assert.match(ui.get("#status").textContent, /вручную/);
});

for (const outcome of ["network", "http", "json"]) {
  test(`ошибка ${outcome} очищает старый черновик`, async () => {
    const ui = page(async () => {
      if (outcome === "network") throw new Error("Сеть недоступна");
      if (outcome === "json") return { json: async () => { throw new SyntaxError(); } };
      return reply({ status: "server_error" }, 500);
    });
    ui.get("#draft").textContent = "Старый ответ";
    await ui.submit("Заявка");
    assert.equal(ui.get("#draft").textContent, "");
    assert.match(ui.get("#status").textContent, /вручную/);
  });
}

for (const oldFails of [false, true]) {
  test(`поздний ${oldFails ? "сбой" : "ответ"} не затирает новый результат`, async () => {
    const first = deferred();
    const second = deferred();
    const requests = [];
    const ui = page((url, options) => {
      requests.push(options);
      // Транспорт намеренно игнорирует отмену: проверяем защиту по номеру запроса.
      return requests.length === 1 ? first.promise : second.promise;
    });
    const a = ui.submit("Первая заявка");
    const b = ui.submit("Вторая заявка");
    assert.equal(requests[0].signal.aborted, true);
    second.resolve(reply({ status: "ready", topic: "pricing", draft: "Новый ответ" }));
    await b;
    if (oldFails) first.reject(new Error("Поздняя ошибка"));
    else first.resolve(reply({ status: "ready", topic: "delivery", draft: "Старый ответ" }));
    await a;
    assert.equal(ui.get("#draft").textContent, "Новый ответ");
    assert.equal(ui.get("#topic").textContent, "Стоимость");
    assert.match(ui.get("#status").textContent, /Ответ подготовлен/);
  });
}

test("изменение текста не позволяет показать ответ предыдущей заявки", async () => {
  const pending = deferred();
  const ui = page(() => pending.promise);
  const request = ui.submit("Старый текст");
  ui.edit("Новый текст");
  pending.resolve(reply({ status: "ready", topic: "other", draft: "Устаревший ответ" }));
  await request;
  assert.equal(ui.get("#draft").textContent, "");
  assert.equal(ui.get("#status").textContent, "");
});
