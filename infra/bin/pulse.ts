#!/usr/bin/env node
// PULSE on AWS: CloudFront -> EC2 (nginx + FastAPI) in a private subnet -> RDS PostgreSQL.
//   cd infra && npm install && npm run deploy
// Optional, once a domain exists (certificate must be in us-east-1 for CloudFront):
//   npx cdk deploy --all -c domainName=pulse.example.com -c certificateArn=arn:aws:acm:us-east-1:...
import { App, Tags } from 'aws-cdk-lib';
import { PulseAppStack } from '../lib/app-stack.js';
import { PulseDataStack } from '../lib/data-stack.js';

const app = new App();
// us-east-2 (Ohio): the account's organization policy blocks us-east-1 for these services.
// Override with -c region=<region>.
const env = { account: process.env.CDK_DEFAULT_ACCOUNT, region: app.node.tryGetContext('region') ?? 'us-east-2' };

const data = new PulseDataStack(app, 'PulseData', {
  env,
  terminationProtection: true,
  description: 'PULSE network, PostgreSQL database and secrets',
});

new PulseAppStack(app, 'PulseApp', {
  env,
  description: 'PULSE application server and CloudFront distribution',
  data,
  domainName: app.node.tryGetContext('domainName'),
  certificateArn: app.node.tryGetContext('certificateArn'),
});

Tags.of(app).add('application', 'pulse');
