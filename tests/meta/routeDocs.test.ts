// Nitro reads `defineRouteMeta` from the source without running it: anything that isn't a plain literal is silently
// left out of the OpenAPI document, which clients are written from
import { describe, expect, test } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import ts from "typescript";

const server = join(import.meta.dir, "../../server");

function computed(node: ts.Node): boolean {
    return ts.isSpreadElement(node) || ts.isSpreadAssignment(node) || ts.isShorthandPropertyAssignment(node)
        || ts.isCallExpression(node) || ts.isTemplateExpression(node) || ts.isBinaryExpression(node)
        || (ts.isIdentifier(node) && !(ts.isPropertyAssignment(node.parent) && node.parent.name === node));
}

function offenders(file: string): string[] {
    const source = ts.createSourceFile(file, readFileSync(file, "utf8"), ts.ScriptTarget.Latest, true);
    const found: string[] = [];
    const visit = (node: ts.Node, inMeta: boolean) => {
        if (ts.isCallExpression(node) && node.expression.getText() === "defineRouteMeta") return node.arguments.forEach((arg) => visit(arg, true));
        if (inMeta && computed(node)) return void found.push(`${file.slice(server.length + 1)}: ${node.getText().slice(0, 80)}`);
        ts.forEachChild(node, (child) => visit(child, inMeta));
    };
    visit(source, false);
    return found;
}

describe("route docs", () => {
    test("every defineRouteMeta is made of literals only", () => {
        const files = readdirSync(server, { recursive: true, encoding: "utf8" }).filter((file) => file.endsWith(".ts"));
        expect(files.length).toBeGreaterThan(100);
        expect(files.flatMap((file) => offenders(join(server, file)))).toEqual([]);
    });
});
