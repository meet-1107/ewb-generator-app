import React, { useState } from 'react';
import { Field, SelectField } from '@/components/AppUI';
import { BUSINESS_CATEGORIES, BUSINESS_TYPES, MAX_BUSINESS_KIND, OTHER_BUSINESS_CATEGORY, OTHER_BUSINESS_TYPE } from '@/lib/domain';

const optionsOf = (list: readonly string[], other: string) => [...list, other].map((value) => ({ value, label: value }));
const typeOptions = optionsOf(BUSINESS_TYPES, OTHER_BUSINESS_TYPE);
const categoryOptions = optionsOf(BUSINESS_CATEGORIES, OTHER_BUSINESS_CATEGORY);

type Kind = { businessType?: string; businessCategory?: string };

/** Business type, then business category: picked from a list, or written by the user after "Other". */
export function BusinessKindFields({ value, onChange }: { value: Kind; onChange: (change: Kind) => void }) {
  return (
    <>
      <KindField label="Business type" placeholder="Choose business type" ownLabel="Write your business type" ownPlaceholder="For example: Import and export" options={typeOptions} other={OTHER_BUSINESS_TYPE} value={value.businessType ?? ''} onChange={(businessType) => onChange({ businessType })} testID="business-type" />
      <KindField label="Business category" placeholder="Choose business category" ownLabel="Write your business category" ownPlaceholder="For example: Toys and gifts" options={categoryOptions} other={OTHER_BUSINESS_CATEGORY} value={value.businessCategory ?? ''} onChange={(businessCategory) => onChange({ businessCategory })} testID="business-category" />
    </>
  );
}

function KindField({ label, placeholder, ownLabel, ownPlaceholder, options, other, value, onChange, testID }: { label: string; placeholder: string; ownLabel: string; ownPlaceholder: string; options: { value: string; label: string }[]; other: string; value: string; onChange: (value: string) => void; testID: string }) {
  // Kept apart from the value: words typed so far may match one of the list ("Retail" on the way to "Retail and repair").
  const [writing, setWriting] = useState(value === other || (value !== '' && !options.some((option) => option.value === value)));
  return (
    <>
      <SelectField label={label} value={writing ? other : value} placeholder={placeholder} options={options} onSelect={(next) => { setWriting(next === other); if (next !== other || !writing) onChange(next); }} testID={testID} />
      {writing ? (
        // Left empty, it is saved as plain "Other".
        <Field label={ownLabel} value={value === other ? '' : value} onChangeText={(text) => onChange(text.trim() ? text : other)} placeholder={ownPlaceholder} autoCapitalize="words" maxLength={MAX_BUSINESS_KIND} testID={`${testID}-own`} />
      ) : null}
    </>
  );
}
