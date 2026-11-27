import { Check, PlusCircle } from "lucide-react";
import { Badge } from "@/components/ui/badge";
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
import { Separator } from "@/components/ui/separator";
import { cn } from "@/lib/utils";
import type { FacetedFilterOption } from "./types";

export function DataTableFacetedFilter({
  title,
  options,
  selectedValues,
  onChange,
}: {
  title: string;
  options: FacetedFilterOption[];
  selectedValues: string[];
  onChange: (next: string[]) => void;
}) {
  const selectedSet = new Set(selectedValues);

  const toggleValue = (val: string) => {
    const next = new Set(selectedSet);

    if (next.has(val)) {
      next.delete(val);
    } else {
      next.add(val);
    }

    onChange([...next]);
  };

  return (
    <Popover>
      <PopoverTrigger asChild>
        <Button
          variant="outline"
          size="xs"
          className="h-8 border-dashed px-2.5 font-mono text-[11px]"
        >
          <PlusCircle className="h-3.5 w-3.5 text-muted-foreground" />
          <span>{title}</span>
          {selectedSet.size > 0 && (
            <>
              <Separator orientation="vertical" className="mx-1 h-3.5" />
              <Badge variant="concrete" className="px-1.5 font-normal lg:hidden">
                {selectedSet.size}
              </Badge>
              <div className="hidden items-center gap-1 lg:flex">
                {selectedSet.size > 2 ? (
                  <Badge variant="concrete" className="px-1.5 font-normal">
                    {selectedSet.size} selected
                  </Badge>
                ) : (
                  options
                    .filter((opt) => selectedSet.has(opt.value))
                    .map((opt) => (
                      <Badge key={opt.value} variant="concrete" className="px-1.5 font-normal">
                        {opt.label}
                      </Badge>
                    ))
                )}
              </div>
            </>
          )}
        </Button>
      </PopoverTrigger>
      <PopoverContent
        className="w-max min-w-48 max-w-[min(22rem,calc(100vw-2rem))] p-0"
        align="start"
      >
        <Command>
          <CommandInput placeholder={title} className="h-8 text-xs" />
          <CommandList>
            <CommandEmpty>No options found.</CommandEmpty>
            <CommandGroup>
              {options.map((option) => {
                const isSelected = selectedSet.has(option.value);

                return (
                  <CommandItem
                    key={option.value}
                    value={option.label}
                    onSelect={() => toggleValue(option.value)}
                    className="pr-3 text-xs"
                  >
                    <div
                      className={cn(
                        "mr-1.5 flex h-3.5 w-3.5 shrink-0 items-center justify-center rounded-sm border border-primary",
                        isSelected
                          ? "bg-primary text-primary-foreground"
                          : "opacity-50 [&_svg]:invisible",
                      )}
                    >
                      <Check className="h-2.5 w-2.5" />
                    </div>
                    <span className="whitespace-nowrap">{option.label}</span>
                  </CommandItem>
                );
              })}
            </CommandGroup>
            {selectedSet.size > 0 && (
              <>
                <CommandSeparator />
                <CommandGroup>
                  <CommandItem
                    onSelect={() => onChange([])}
                    className="justify-center text-center font-mono text-[11px]"
                  >
                    Clear filters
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
