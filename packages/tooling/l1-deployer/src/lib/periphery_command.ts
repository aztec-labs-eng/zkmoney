import { readFileSync } from 'node:fs';

import { peripheryBridgesFile } from '../bridge/bridges_file.js';
import { playgroundFoundation } from './aws_param_helpers.js';
import { hex64, parseJson, record, requireValue, stringField } from './commands.js';
import { peripheryContext } from './environment.js';
import { sha256 } from './s3_catalog_store.js';

export function peripheryContextCommand(args: string[]) {
  const [mode, environment, input, ...extra] = args;
  requireValue(
    environment &&
      extra.length === 0 &&
      ((mode === 'destination' && input === undefined) || ((mode === 'backend' || mode === 'root-inputs') && input)),
    'usage: periphery_context {destination SCOPE | backend SCOPE PROJECT | root-inputs SCOPE INPUTS_JSON}',
  );
  const context = peripheryContext(environment);
  requireValue(context.kind === 'playground', 'expected a resolved playground periphery target');
  const { source, destination } = context;
  if (mode === 'backend') {
    const project = stringField(input, 'project', /^[a-z][a-z0-9-]*$/);
    const facts = record(playgroundFoundation(environment).etherplan, 'playground foundation Etherplan facts');
    console.log(
      JSON.stringify({
        kind: 'aws',
        region: destination.region,
        tableName: stringField(facts.table_name, 'Etherplan table name', /^(?!REPLACE_)[A-Za-z0-9_.-]{3,255}$/),
        bucket: stringField(facts.bucket, 'Etherplan bucket', /^[a-z0-9][a-z0-9.-]{1,61}[a-z0-9]$/),
        kmsKeyId: stringField(facts.kms_key_arn, 'Etherplan KMS key ARN', /^arn:aws:kms:[^:]+:\d{12}:key\/[a-z0-9-]+$/),
        confirmations: 1,
        scope: { project, environment: destination.scope, label: 'main' },
      }),
    );
  } else if (mode === 'root-inputs') {
    const evidence = record(parseJson(readFileSync(input!), 'root inputs'), 'root inputs');
    requireValue(evidence.environment === environment, 'root inputs belong to another periphery destination');
    const bindings = record(evidence.externalBindings, 'root inputs bindings');
    const bridge = record(bindings.bridgesFile, 'root inputs bridge snapshot');
    requireValue(
      bridge.url === source.bridgeManifestUrl && bridge.sha256 === source.snapshot.sha256,
      'root inputs belong to another playground bridge snapshot',
    );
    peripheryBridgesFile(environment, bridge);
    const varFile = stringField(evidence.varFile, 'root variable file');
    const digest = stringField(evidence.varFileSha256, 'root variable file SHA-256', hex64);
    requireValue(sha256(readFileSync(varFile)) === digest, 'root variable file SHA-256 mismatch');
    console.log(varFile);
  } else {
    console.log(JSON.stringify({ ...destination, target: destination.scope, l1RpcUrl: source.l1RpcUrl }));
  }
}
