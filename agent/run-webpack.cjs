const webpack = require('webpack');
const config = require('./webpack.config.cjs');

webpack(config, (err, stats) => {
  if (err) {
    console.error('FATAL', err.message);
    process.exit(1);
  }
  console.log(stats.toString({ errors: true, warnings: false, colors: false }));
  process.exit(stats.hasErrors() ? 1 : 0);
});
