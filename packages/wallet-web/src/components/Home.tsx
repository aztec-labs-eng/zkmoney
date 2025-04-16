import { useState } from "react";
import { AccountDisplay } from "./Account";
import { Balance } from "./Balances";

export function Home() {
  return (
    <>
      <AccountDisplay />
      <Balance />
    </>
  );
}
