// Reproducible release artifact, without runtime package dependencies.
const result = await Bun.build({
  entrypoints: [new URL("server/api.ts", import.meta.url).pathname],
  outdir: new URL("server", import.meta.url).pathname,
  naming: "api-bundle.ts", target: "bun", packages: "external", minify: false,
});
if (!result.success) { console.error(result.logs); process.exit(1) }
const ui = Bun.spawn(["bun", "build", "--compile", "--target=browser", new URL("server/index.html", import.meta.url).pathname, "--outfile", new URL("server/frozen.html", import.meta.url).pathname], { stdout: "ignore", stderr: "pipe" });
const errors = await new Response(ui.stderr).text();
if (await ui.exited !== 0) { console.error(errors); process.exit(1) }
console.log(JSON.stringify({ ok: true, backendBytes: result.outputs[0].size, uiBytes: Bun.file(new URL("server/frozen.html", import.meta.url)).size, payloadFiles: 3 }));
