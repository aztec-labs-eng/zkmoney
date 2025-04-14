import { useState } from "react";
import { AccountWidget } from "./Account";
import { Balance } from "./Balances";

export function Home() {
  return (
    <>
      <AccountWidget />
      <Balance />
    </>
  );
}
