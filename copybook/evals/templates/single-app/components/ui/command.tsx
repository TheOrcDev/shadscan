"use client";

import { Command as CommandPrimitive } from "cmdk";
import type * as React from "react";

import { cn } from "@/lib/utils";

function CommandDialog({
  className,
  ...props
}: React.ComponentProps<typeof CommandPrimitive.Dialog>) {
  return (
    <CommandPrimitive.Dialog
      className={cn("rounded-lg border bg-background shadow-lg", className)}
      data-slot="command-dialog"
      {...props}
    />
  );
}

function CommandInput(
  props: React.ComponentProps<typeof CommandPrimitive.Input>
) {
  return <CommandPrimitive.Input data-slot="command-input" {...props} />;
}

function CommandList(props: React.ComponentProps<typeof CommandPrimitive.List>) {
  return <CommandPrimitive.List data-slot="command-list" {...props} />;
}

function CommandEmpty(
  props: React.ComponentProps<typeof CommandPrimitive.Empty>
) {
  return <CommandPrimitive.Empty data-slot="command-empty" {...props} />;
}

function CommandGroup(
  props: React.ComponentProps<typeof CommandPrimitive.Group>
) {
  return <CommandPrimitive.Group data-slot="command-group" {...props} />;
}

function CommandItem(props: React.ComponentProps<typeof CommandPrimitive.Item>) {
  return <CommandPrimitive.Item data-slot="command-item" {...props} />;
}

export {
  CommandDialog,
  CommandEmpty,
  CommandGroup,
  CommandInput,
  CommandItem,
  CommandList,
};
