import { useState } from "react";
import { Account } from "./Account";
import { Balance } from "./Balances";

export function Home() {
  return (
    <>
      <Account />
      <Balance />
    </>
  );
}
