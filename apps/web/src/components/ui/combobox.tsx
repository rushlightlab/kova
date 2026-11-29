import { useState } from "react";
import { Check, ChevronsUpDown, Loader2, Plus, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import {
  Command,
  CommandEmpty,
  CommandGroup,
  CommandInput,
  CommandItem,
  CommandList,
  CommandSeparator,
} from "@/components/ui/command";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { cn } from "@/lib/utils";

export interface ComboboxOption {
  value: string;
  label: string;
}

export interface ComboboxProps {
  options: readonly ComboboxOption[];
  value: string;
  onValueChange: (value: string) => void;
  placeholder?: string;
  searchPlaceholder?: string;
  emptyText?: string;
  disabled?: boolean;
  loading?: boolean;
  allowCustom?: boolean;
  className?: string;
  id?: string;
  "aria-label"?: string;
}

export interface MultiComboboxProps {
  options: readonly ComboboxOption[];
  values: readonly string[];
  onValuesChange: (values: string[]) => void;
  placeholder?: string;
  searchPlaceholder?: string;
  emptyText?: string;
  clearLabel?: string;
  disabled?: boolean;
  loading?: boolean;
  allowCustom?: boolean;
  className?: string;
  id?: string;
  "aria-label"?: string;
}

export function Combobox({
  options,
  value,
  onValueChange,
  placeholder = "Select an option...",
  searchPlaceholder = "Search...",
  emptyText = "No options found.",
  disabled = false,
  loading = false,
  allowCustom = false,
  className,
  id,
  "aria-label": ariaLabel,
}: ComboboxProps) {
  const [open, setOpen] = useState(false);
  const [search, setSearch] = useState("");

  const handleOpenChange = (nextOpen: boolean) => {
    setOpen(nextOpen);

    if (!nextOpen) {
      setSearch("");
    }
  };

  const selectedOption = options.find((opt) => opt.value === value);
  const displayLabel = selectedOption ? selectedOption.label : value;
  const trimmedSearch = search.trim();

  const hasExactMatch = options.some(
    (opt) =>
      opt.value.toLowerCase() === trimmedSearch.toLowerCase() ||
      opt.label.toLowerCase() === trimmedSearch.toLowerCase(),
  );

  const showCustomItem = allowCustom && trimmedSearch.length > 0 && !hasExactMatch;

  return (
    <Popover open={open} onOpenChange={handleOpenChange} modal>
      <PopoverTrigger asChild>
        <Button
          id={id}
          type="button"
          variant="outline"
          role="combobox"
          aria-expanded={open}
          aria-label={ariaLabel}
          disabled={disabled}
          className={cn(
            "h-8 w-full justify-between px-2.5 font-mono text-xs font-normal",
            !displayLabel && "text-muted-foreground",
            className,
          )}
        >
          <span className="truncate">{displayLabel || placeholder}</span>
          {loading ? (
            <Loader2 className="h-3.5 w-3.5 shrink-0 animate-spin opacity-60" />
          ) : (
            <ChevronsUpDown className="h-3.5 w-3.5 shrink-0 opacity-50" />
          )}
        </Button>
      </PopoverTrigger>
      <PopoverContent className="w-(--radix-popover-trigger-width) min-w-48 p-0" align="start">
        <Command>
          <CommandInput
            value={search}
            onValueChange={setSearch}
            placeholder={searchPlaceholder}
            className="h-8 text-xs"
          />
          <CommandList>
            <CommandEmpty className="py-4 text-center font-mono text-xs text-muted-foreground">
              {loading ? "Loading..." : emptyText}
            </CommandEmpty>
            {options.length > 0 && (
              <CommandGroup>
                {options.map((opt) => {
                  const selected = opt.value === value;

                  return (
                    <CommandItem
                      key={opt.value}
                      value={`${opt.label} ${opt.value}`}
                      onSelect={() => {
                        onValueChange(opt.value);
                        handleOpenChange(false);
                      }}
                      className="font-mono text-xs"
                    >
                      <Check
                        className={cn(
                          "h-3.5 w-3.5 shrink-0 text-primary",
                          selected ? "opacity-100" : "opacity-0",
                        )}
                      />
                      <span className="truncate">{opt.label}</span>
                    </CommandItem>
                  );
                })}
              </CommandGroup>
            )}
            {showCustomItem && (
              <CommandGroup>
                <CommandItem
                  value={trimmedSearch}
                  onSelect={() => {
                    onValueChange(trimmedSearch);
                    handleOpenChange(false);
                  }}
                  className="font-mono text-xs"
                >
                  <Plus className="h-3.5 w-3.5 shrink-0 text-primary" />
                  <span className="truncate">Use &ldquo;{trimmedSearch}&rdquo;</span>
                </CommandItem>
              </CommandGroup>
            )}
          </CommandList>
        </Command>
      </PopoverContent>
    </Popover>
  );
}

export function MultiCombobox({
  options,
  values,
  onValuesChange,
  placeholder = "Select options...",
  searchPlaceholder = "Search...",
  emptyText = "No options found.",
  clearLabel = "Clear selection",
  disabled = false,
  loading = false,
  allowCustom = false,
  className,
  id,
  "aria-label": ariaLabel,
}: MultiComboboxProps) {
  const [open, setOpen] = useState(false);
  const [search, setSearch] = useState("");

  const handleOpenChange = (nextOpen: boolean) => {
    setOpen(nextOpen);

    if (!nextOpen) {
      setSearch("");
    }
  };

  const optionByValue = new Map<string, ComboboxOption>(options.map((opt) => [opt.value, opt]));

  const mergedOptions: ComboboxOption[] = [...options];

  for (const val of values) {
    if (!optionByValue.has(val)) {
      const customOpt: ComboboxOption = { value: val, label: val };
      optionByValue.set(val, customOpt);
      mergedOptions.push(customOpt);
    }
  }

  const selectedSet = new Set(values);
  const trimmedSearch = search.trim();

  const hasExactMatch = mergedOptions.some(
    (opt) =>
      opt.value.toLowerCase() === trimmedSearch.toLowerCase() ||
      opt.label.toLowerCase() === trimmedSearch.toLowerCase(),
  );

  const showCustomItem = allowCustom && trimmedSearch.length > 0 && !hasExactMatch;

  const toggleValue = (target: string) => {
    if (selectedSet.has(target)) {
      onValuesChange(values.filter((v) => v !== target));
    } else {
      onValuesChange([...values, target]);
    }
  };

  return (
    <Popover open={open} onOpenChange={handleOpenChange} modal>
      <PopoverTrigger asChild>
        <div
          id={id}
          role="combobox"
          tabIndex={disabled ? -1 : 0}
          aria-expanded={open}
          aria-label={ariaLabel}
          aria-disabled={disabled || undefined}
          onKeyDown={(e) => {
            if (disabled) return;

            if (e.target === e.currentTarget && (e.key === "Enter" || e.key === " ")) {
              e.preventDefault();
              handleOpenChange(!open);
            }
          }}
          className={cn(
            "flex min-h-8 w-full cursor-pointer items-center justify-between gap-2 rounded-md border border-input bg-background px-2.5 py-1 text-left font-mono text-xs shadow-xs transition-[color,box-shadow] outline-none hover:bg-accent/40 focus-visible:border-ring focus-visible:ring-[3px] focus-visible:ring-ring/50",
            disabled && "pointer-events-none cursor-not-allowed opacity-50",
            className,
          )}
        >
          <div className="flex min-w-0 flex-1 flex-wrap items-center gap-1">
            {values.length === 0 ? (
              <span className="truncate text-muted-foreground">{placeholder}</span>
            ) : (
              values.map((val) => {
                const label = optionByValue.get(val)?.label ?? val;

                return (
                  <span
                    key={val}
                    className="inline-flex items-center gap-1 rounded border border-border bg-secondary px-1.5 py-0.5 font-mono text-[11px] leading-none text-foreground"
                  >
                    <span className="max-w-[160px] truncate">{label}</span>
                    <button
                      type="button"
                      aria-label={`Remove ${label}`}
                      onPointerDown={(e) => e.stopPropagation()}
                      onClick={(e) => {
                        e.stopPropagation();
                        toggleValue(val);
                      }}
                      className="rounded text-muted-foreground transition-colors hover:text-destructive"
                    >
                      <X className="h-2.5 w-2.5" />
                    </button>
                  </span>
                );
              })
            )}
          </div>
          {loading ? (
            <Loader2 className="h-3.5 w-3.5 shrink-0 animate-spin opacity-60" />
          ) : (
            <ChevronsUpDown className="h-3.5 w-3.5 shrink-0 opacity-50" />
          )}
        </div>
      </PopoverTrigger>
      <PopoverContent className="w-(--radix-popover-trigger-width) min-w-52 p-0" align="start">
        <Command>
          <CommandInput
            value={search}
            onValueChange={setSearch}
            placeholder={searchPlaceholder}
            className="h-8 text-xs"
          />
          <CommandList>
            <CommandEmpty className="py-4 text-center font-mono text-xs text-muted-foreground">
              {loading ? "Loading..." : emptyText}
            </CommandEmpty>
            {mergedOptions.length > 0 && (
              <CommandGroup>
                {mergedOptions.map((opt) => {
                  const isSelected = selectedSet.has(opt.value);

                  return (
                    <CommandItem
                      key={opt.value}
                      value={`${opt.label} ${opt.value}`}
                      onSelect={() => toggleValue(opt.value)}
                      className="font-mono text-xs"
                    >
                      <div
                        className={cn(
                          "flex h-3.5 w-3.5 shrink-0 items-center justify-center rounded-sm border border-primary",
                          isSelected
                            ? "bg-primary text-primary-foreground"
                            : "opacity-50 [&_svg]:invisible",
                        )}
                      >
                        <Check className="h-2.5 w-2.5" />
                      </div>
                      <span className="truncate">{opt.label}</span>
                    </CommandItem>
                  );
                })}
              </CommandGroup>
            )}
            {showCustomItem && (
              <CommandGroup>
                <CommandItem
                  value={trimmedSearch}
                  onSelect={() => {
                    if (!selectedSet.has(trimmedSearch)) {
                      onValuesChange([...values, trimmedSearch]);
                    }

                    setSearch("");
                  }}
                  className="font-mono text-xs"
                >
                  <Plus className="h-3.5 w-3.5 shrink-0 text-primary" />
                  <span className="truncate">Add &ldquo;{trimmedSearch}&rdquo;</span>
                </CommandItem>
              </CommandGroup>
            )}
            {values.length > 0 && (
              <>
                <CommandSeparator />
                <CommandGroup>
                  <CommandItem
                    onSelect={() => onValuesChange([])}
                    className="justify-center text-center font-mono text-[11px]"
                  >
                    {clearLabel}
                  </CommandItem>
                </CommandGroup>
              </>
            )}
          </CommandList>
        </Command>
      </PopoverContent>
    </Popover>
  );
}
