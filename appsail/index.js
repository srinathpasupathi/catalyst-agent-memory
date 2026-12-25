'use strict';

const { createApp } = require('./app');
const { createStore } = require('./store');

// AppSail tells the app which port to use. 9000 is only for running it on your own machine.
const port = process.env.X_ZOHO_CATALYST_LISTEN_PORT || 9000;

createApp({ createStore, env: process.env }).listen(port, (err) => {
  if (err) throw err;
  console.log(`Memory server listening on port ${port}`);
});
