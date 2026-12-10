#!/usr/bin/env node
// CRA uses NODE_ENV=production for every build; load only the development
// publishable key explicitly when building hosting for the development project.
const fs=require('node:fs'),path=require('node:path');
const { spawnSync } = require('node:child_process');
const dotenv=require('dotenv');
const file=path.resolve(__dirname,'../.env.development.local');
const env=fs.existsSync(file)?dotenv.parse(fs.readFileSync(file)):{};
const key=env.REACT_APP_STRIPE_DEVELOPMENT_PUBLISHABLE_KEY || process.env.REACT_APP_STRIPE_DEVELOPMENT_PUBLISHABLE_KEY || '';
if(key&&!key.startsWith('pk_test_'))throw Error('Development hosting requires a Stripe test publishable key.');
process.env.REACT_APP_FIREBASE_ENV='development';
process.env.REACT_APP_STRIPE_DEVELOPMENT_PUBLISHABLE_KEY=key;
const build = spawnSync(process.execPath, [require.resolve('react-scripts/scripts/build')], { stdio: 'inherit' });
if (build.error) throw build.error;
if (build.status !== 0) process.exit(build.status || 1);
const projectRoot = path.resolve(__dirname, '..');
const buildDirectory = path.resolve(projectRoot, process.env.BUILD_PATH || 'build');
fs.cpSync(path.join(projectRoot, 'fixtures/dev-fixtures'), path.join(buildDirectory, 'dev-fixtures'), { recursive: true });
