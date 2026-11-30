import { useId, useState } from 'react';
import * as SelectPrimitive from '@radix-ui/react-select';

export default function Select({
  value,
  onValueChange,
  options,
  placeholder,
  className,
  contentClassName,
  disabled,
  ...triggerProps
}) {
  const [open, setOpen] = useState(false);
  const emptyItemValue = useId();
  const selectedValue = String(value ?? '');
  const selected = options.find((option) => String(option.value) === selectedValue);

  return (
    <SelectPrimitive.Root
      value={selected && !selectedValue ? emptyItemValue : selectedValue}
      onValueChange={(next) => onValueChange(next === emptyItemValue ? '' : next)}
      open={open}
      onOpenChange={setOpen}
      disabled={disabled}
    >
      <SelectPrimitive.Trigger
        {...triggerProps}
        data-slot="select-trigger"
        className={className ? 'select-trigger ' + className : 'select-trigger'}
      >
        <span className="select-value" data-slot="select-value">
          <SelectPrimitive.Value placeholder={placeholder}>{selected?.label}</SelectPrimitive.Value>
        </span>
        <SelectPrimitive.Icon asChild>
          <span className="select-chevron" />
        </SelectPrimitive.Icon>
      </SelectPrimitive.Trigger>

      {/* Radix retains closed content in a detached fragment by default. */}
      {open && (
        <SelectPrimitive.Portal>
          <SelectPrimitive.Content
            aria-label={triggerProps['aria-label']}
            data-slot="select-content"
            className={contentClassName ? 'select-content ' + contentClassName : 'select-content'}
            position="popper"
            align="start"
            sideOffset={4}
          >
            <SelectPrimitive.ScrollUpButton className="select-scroll-button select-scroll-up">
              <span className="select-chevron" />
            </SelectPrimitive.ScrollUpButton>
            <SelectPrimitive.Viewport className="select-viewport">
              {options.map(({ value: itemValue, label, disabled: itemDisabled }) => {
                const item = String(itemValue) || emptyItemValue;
                return (
                  <SelectPrimitive.Item
                    key={item}
                    value={item}
                    disabled={itemDisabled}
                    textValue={label}
                    data-slot="select-item"
                    className="select-item"
                  >
                    <SelectPrimitive.ItemText>{label}</SelectPrimitive.ItemText>
                    <SelectPrimitive.ItemIndicator className="select-indicator" aria-hidden="true">
                      ✓
                    </SelectPrimitive.ItemIndicator>
                  </SelectPrimitive.Item>
                );
              })}
            </SelectPrimitive.Viewport>
            <SelectPrimitive.ScrollDownButton className="select-scroll-button select-scroll-down">
              <span className="select-chevron" />
            </SelectPrimitive.ScrollDownButton>
          </SelectPrimitive.Content>
        </SelectPrimitive.Portal>
      )}
    </SelectPrimitive.Root>
  );
}
