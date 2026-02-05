# new pay to email contract (WIP)

- add cancell period and expiry with more granular timestamp checks
  - use semi-protocol contract, PublicChecks ( formerly Router contract )
- no more deployment but singleton
  - constructor takes configs, e.g. admin, email registry address, min/max claim delay, min/max
    claim window
  - admin needed for upcoming upgdarability functionality too.
- deposit / claim / refund
  - needs authwit, but not complext as it doesn't come with deployment anymore.
- mapping ( deposit id => pay to email note )
- just escrow
  - this contract holds its own pubkeys for encryption
  - sender privacy is preserved as no need to add sender to the note.
  - recipient doesn't have to register sender but this contract's address only.
  - no need to use partial note ( amount already known ) or anything complex stuff
- no griefing opportunity for sender that technically used to be able to deploy/create send_to_email
  note but doesn't transfer token to the send_to_email contract.

## TODO

- determins delay value for Config state. longer delay = less chance of tx invalided
- use SingleUseClaim ( not available in thsi version, 20251212 )
- move aud checks to email registry call as helper methods, enqueued by pay to email contract.
  - help reduce leackage of "seems that claiming just happend in this contract"
  - public enquque_incognito can hide sender (this paytoemail contract in thsi case)
- have PayToEmail service extends ServiceContractBase
- privately_check_timestamp_range instead of privately_check_timestamp ( needs PR )
- pay to email id is not collision resistant yet. needs index or sort.
- support batch-deposits

## concern

- gate count. more enqueued public calls, not deployment but authwit check.
- not sure if there is really no need not to include sender until tested
- just need non-small refactors in ts.
