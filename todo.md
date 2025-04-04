what i need to do is. 

1. When a user signs in with their email and an acount is created, i need to get the initalisation hash from the contract and send it to the backend with the mapping of the subhash

2. when a user wants to import an account where they used the email to initialise the account, they can sign in with their email. this gets the sub, they can get the initalisation hash, and use this to reinstantiate the account.


this would only be needed for when a user needs to import an account from another pxe, if they used the constructor_email to do this then they will need to do this. If they did not, the current account import should work ok