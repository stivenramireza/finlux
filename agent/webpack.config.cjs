/**
 * Webpack config for bundling the ALREADY-COMPILED NestJS agent (`dist/`) into
 * a single, self-contained CommonJS file for the Lambda Web Function.
 *
 * Strategy: `nest build` (tsc) compiles TypeScript to `dist/` with
 * `emitDecoratorMetadata` (DI metadata already baked in). Webpack then only
 * *bundles* that JavaScript plus its node_modules dependencies into one file —
 * it never touches TypeScript, so there is no ts-loader/TypeScript version
 * coupling. The result needs NO node_modules at runtime, which removes the
 * pnpm-symlink portability problem that broke the first deploy
 * (`@nestjs/common` -> `uid` not resolvable on Lambda).
 */
const path = require('node:path');
const webpack = require('webpack');

module.exports = {
  mode: 'production',
  target: 'node',
  // The compiled bootstrap (ESM output from tsc).
  entry: path.resolve(__dirname, 'dist/main.js'),
  experiments: { outputModule: false },
  output: {
    path: path.resolve(__dirname, 'dist-bundle'),
    filename: 'main.js',
    libraryTarget: 'commonjs2',
  },
  resolve: {
    extensions: ['.js', '.json', '.node'],
    // tsc emits NodeNext ESM specifiers (`./x.js`); they already point at real
    // emitted files in dist/, so default resolution works.
  },
  // Bundle everything (no externals) -> self-contained output, no node_modules.
  externals: {},
  plugins: [
    // NestJS lazily require()s optional platform/transport packages it does not
    // use here. Ignore them so the bundle does not fail on missing optional deps.
    new webpack.IgnorePlugin({
      checkResource(resource) {
        const optional = [
          '@nestjs/microservices',
          '@nestjs/websockets',
          '@nestjs/platform-socket.io',
          '@grpc/grpc-js',
          '@grpc/proto-loader',
          'kafkajs',
          'mqtt',
          'nats',
          'amqplib',
          'amqp-connection-manager',
          'ioredis',
          'redis',
          'class-transformer/storage',
        ];
        return optional.some(
          (o) => resource === o || resource.startsWith(`${o}/`),
        );
      },
    }),
  ],
  optimization: {
    // Keep class/function names: NestJS DI and class-validator rely on them.
    minimize: false,
  },
  stats: 'errors-only',
  node: { __dirname: false, __filename: false },
};
