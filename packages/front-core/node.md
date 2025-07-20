Considerations

# backend

## rpc

- methods can stay there
- popup account manager & ui manager: should stay in wallet-web

## services

pretty much no changes

## storages

- storage classes detect env
  - whether its web or mobile
  - if mobile, whether its ios or android
- properly store and load data in diff envs
-

# hooks

- things that are supposed to be in only-web
  - useBroadcastChannel
  - useCopyText ( it relies on navigator api, but can be modularized depending on env?)
  -

# contexts

- some of contexts somehow import modal components. detach them from contexts and move them to
  components, e.g, App.tsx
- wrap them up. e.g. global, local
-

# types

- web-specific types should go back to web, mobile's too.

# TODO

- move all env stuff from this lib to actual frontend project. To do so, all the methods reliant on
  env variables should get params which are passed from the frontend apps.
- move all things reliant on assets should take params of assets from frontend project, e.g.
  ASSET_CONSTANTS
-

## Whats browser-specific

- Vite/Import.meta.env
- BroadcastChannel API
- WebAuthn API
- Navigator APIs
- Window APIs
- Storage APIs
- IndexedDB
- Crypto API
- Fetch API
- WebSocket API
- Service Worker APIs
- popup
- window focus

# before

## wallet-web

- src
  - backend
  - components
  - contexts
  - hooks
  - pages
  - types
  - utils

# after

## front-core

- src
  - backend
  - contexts
  - hooks
  - types

## wallet-web

- src
  - components
  - pages

## mobile

- src
  - components
  - pages
