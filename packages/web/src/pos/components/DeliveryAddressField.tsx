"use client";

import { AddressField } from "@/components/AddressField";
import { useMerchant } from "../hooks/queries";
import { useApi } from "../hooks/useApi";

/** The POS delivery address: suggests Singapore addresses while the server has address lookup on. */
export function DeliveryAddressField({ value, onChange }: { value: string; onChange: (v: string) => void }) {
  const api = useApi();
  const lookup = useMerchant().data?.address_lookup === true;
  return <AddressField api={api} lookup={lookup} label="Delivery address" value={value} onChange={onChange} multiline rows={2} inputClassName="text-line" maxLength={400} />;
}
