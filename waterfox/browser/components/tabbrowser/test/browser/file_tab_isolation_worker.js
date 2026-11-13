/* Any copyright is dedicated to the Public Domain.
 * http://creativecommons.org/publicdomain/zero/1.0/ */

const instance = crypto.randomUUID();
onconnect = event => {
  const port = event.ports[0];
  port.onmessage = () => port.postMessage(instance);
  port.start();
};
