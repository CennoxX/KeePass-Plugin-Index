import Ajv2020 from "npm:ajv@8.20.0/dist/2020.js";

// Validates plugins.json (or the files given as arguments) against plugins.schema.json
var schema = JSON.parse(await Deno.readTextFile("plugins.schema.json"));
var validate = new Ajv2020({ allErrors: true, allowUnionTypes: true }).compile(schema);
var failed = false;
for (var file of Deno.args.length ? Deno.args : ["plugins.json"]) {
  var data = JSON.parse(await Deno.readTextFile(file));
  if (validate(data)) {
    console.log(`${file}: valid`);
    continue;
  }
  failed = true;
  for (var e of validate.errors)
    console.error(`${file}${e.instancePath}: ${e.message}`);
}
if (failed)
  Deno.exit(1);
