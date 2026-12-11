import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { runInNewContext } from "node:vm";
import * as jsx from "react/jsx-runtime";
import { renderToStaticMarkup } from "react-dom/server";
import * as markdown from "react-markdown";
import * as raw from "rehype-raw";
import ts from "typescript";

const source = readFileSync(new URL("../../src/components/bluelayer/announcement-body.tsx", import.meta.url), "utf8");
const { outputText } = ts.transpileModule(source, { compilerOptions: {
	target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.ReactJSX, module: ts.ModuleKind.CommonJS,
	esModuleInterop: false,
} });
const modules = {
	"react/jsx-runtime": jsx, "react-markdown": markdown, "rehype-raw": raw,
	"@tauri-apps/plugin-shell": {}, "@/services/notice-service": {},
};
const exports = {};
runInNewContext(outputText, { exports, URL, require: name => {
	assert.ok(name in modules);
	return modules[name];
} });
const render = content => renderToStaticMarkup(jsx.jsx(exports.AnnouncementBody, {
	content, baseUrl: "https://panel.example.test",
}));

test("a link survives a legacy notice wrapper, resolves panel URL and keeps its label", () => {
	const html = render('<section><font color="blue"><a href="/docs?a=1&amp;b=2">教程</a></font></section>');
	assert.match(html, /<a href="https:\/\/panel.example.test\/docs\?a=1&amp;b=2">教程<\/a>/);
});

test("an escaped HTML anchor becomes clickable while an inline code example remains literal", () => {
	const link = '&lt;a href=&quot;https://docs.example.test/&quot;&gt;手册&lt;/a&gt;';
	const html = render(link + "\n\n`" + link + "`");
	assert.equal((html.match(/<a href=/g) ?? []).length, 1);
	assert.match(html, /<a href="https:\/\/docs.example.test\/">手册<\/a>/);
	assert.match(html, /<code>/);
});

test("Markdown links retain their labels and unsupported addresses remain plain text", () => {
	const html = render('[帮助](https://help.example.test/) 和 [本地](file:///example)');
	assert.match(html, /<a href="https:\/\/help.example.test\/">帮助<\/a>/);
	assert.match(html, /<span>本地<\/span>/);
});
