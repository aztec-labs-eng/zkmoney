/*

1. open popup
2. wait for it: popuploaded response
3. send request to popup via wc rpc
4. wait for response
5. close popup

in connection
what if the url we can get from wallet connect can be passed to the popup?
then connection can be established on the popup without user doing anything on wallet UI.
this can be done in window.postMessage()

*/
