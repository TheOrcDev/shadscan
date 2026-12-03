import { describe, expect, it } from "vitest";
import { fieldErrorsRenderedRule } from "../src/rules/field-errors-rendered";
import { formButtonsHaveExplicitTypeRule } from "../src/rules/form-buttons-have-explicit-type";
import { groupedControlsHaveLegendRule } from "../src/rules/grouped-controls-have-legend";
import { invalidFieldsAssociatedWithErrorsRule } from "../src/rules/invalid-fields-associated-with-errors";
import { personalDataAutocompletePresentRule } from "../src/rules/personal-data-autocomplete-present";
import { validationWiredToFormRule } from "../src/rules/validation-wired-to-form";
import { createRuleFixture, runRule } from "./rule-fixture";

describe("form rules", () => {
  it("requires validation to be wired into detected forms", async () => {
    const fixture = await createRuleFixture();

    try {
      await fixture.write(
        "src/contact.tsx",
        'export function Contact() { return <form><input name="email" /></form>; }'
      );
      expect(
        (await runRule(fixture.rootDir, validationWiredToFormRule)).status
      ).toBe("fail");

      await fixture.write(
        "src/contact.tsx",
        'export function Contact() { return <form><input name="email" type="email" required /></form>; }'
      );
      expect(
        (await runRule(fixture.rootDir, validationWiredToFormRule)).status
      ).toBe("pass");
    } finally {
      await fixture.cleanup();
    }
  });

  // Issue #97: schema.parse()/validate()/validateSync() and valibot v.parse()
  // wire validation into submission; JSON.parse does not.
  it("recognizes schema parse and validate calls as wired validation", async () => {
    const fixture = await createRuleFixture();
    const writeSignup = (submitBody: string) =>
      fixture.write(
        "src/signup.tsx",
        `
          const signupSchema = z.object({ email: z.string().email() });
          export function Signup() {
            async function onSubmit(e) {
              e.preventDefault();
              const raw = Object.fromEntries(new FormData(e.currentTarget));
              ${submitBody}
            }
            return <form onSubmit={onSubmit}><input name="email" /></form>;
          }
        `
      );

    try {
      for (const submitBody of [
        "const values = signupSchema.parse(raw); await signup(values);",
        "const values = await signupSchema.validate(raw); await signup(values);",
        "const values = signupSchema.validateSync(raw); await signup(values);",
        "const values = schema.parse(raw); await signup(values);",
        "const values = v.parse(SignupSchema, raw); await signup(values);",
      ]) {
        await writeSignup(submitBody);
        expect(
          (await runRule(fixture.rootDir, validationWiredToFormRule)).status,
          submitBody
        ).toBe("pass");
      }

      for (const submitBody of [
        "const values = JSON.parse(String(raw.payload)); await signup(values);",
        "const values = payload.validate(raw); await signup(values);",
      ]) {
        await writeSignup(submitBody);
        expect(
          (await runRule(fixture.rootDir, validationWiredToFormRule)).status,
          submitBody
        ).toBe("fail");
      }
    } finally {
      await fixture.cleanup();
    }
  });

  it("requires custom validation errors to be rendered", async () => {
    const fixture = await createRuleFixture();

    try {
      await fixture.write(
        "src/contact.tsx",
        "export function Contact() { const { formState: { errors } } = useForm(); return <form><Input /></form>; }"
      );
      expect(
        (await runRule(fixture.rootDir, fieldErrorsRenderedRule)).status
      ).toBe("fail");

      await fixture.write(
        "src/contact.tsx",
        "export function Contact() { const { formState: { errors } } = useForm(); return <form><Input />{errors.email && <FieldError>{errors.email.message}</FieldError>}</form>; }"
      );
      expect(
        (await runRule(fixture.rootDir, fieldErrorsRenderedRule)).status
      ).toBe("pass");
    } finally {
      await fixture.cleanup();
    }
  });

  it("requires aria-invalid controls to reference error content", async () => {
    const fixture = await createRuleFixture();

    try {
      await fixture.write(
        "src/contact.tsx",
        'export function Contact() { return <Input aria-invalid="true" />; }'
      );
      expect(
        (await runRule(fixture.rootDir, invalidFieldsAssociatedWithErrorsRule))
          .status
      ).toBe("fail");

      await fixture.write(
        "src/contact.tsx",
        'export function Contact() { return <Input aria-invalid="true" aria-describedby="missing-error" />; }'
      );
      expect(
        (await runRule(fixture.rootDir, invalidFieldsAssociatedWithErrorsRule))
          .status
      ).toBe("fail");

      await fixture.write(
        "src/contact.tsx",
        'export function Contact() { return <><Input aria-invalid="true" aria-describedby="email-error" /><FieldError id="email-error">Invalid email</FieldError></>; }'
      );
      expect(
        (await runRule(fixture.rootDir, invalidFieldsAssociatedWithErrorsRule))
          .status
      ).toBe("pass");
    } finally {
      await fixture.cleanup();
    }
  });

  // Issue #79: shadcn FormControl injects aria-describedby into its child, and
  // a sibling FieldError/FormMessage is likely (but unverified) error content.
  it("understands the shadcn Field and FormControl error patterns", async () => {
    const fixture = await createRuleFixture();
    const expectStatus = async (source: string, status: string) => {
      await fixture.write("src/contact.tsx", source);
      expect(
        (await runRule(fixture.rootDir, invalidFieldsAssociatedWithErrorsRule))
          .status,
        source
      ).toBe(status);
    };
    const fieldImports = `
      import { Field, FieldError, FieldLabel } from "@/components/ui/field";
      import { Input } from "@/components/ui/input";
    `;
    const formImports = `
      import { FormControl, FormItem, FormLabel, FormMessage } from "@/components/ui/form";
      import { Input } from "@/components/ui/input";
    `;

    try {
      await expectStatus(
        `${fieldImports}
        export function Contact({ fieldState }) {
          return (
            <Field data-invalid={fieldState.invalid}>
              <FieldLabel htmlFor="email">Email</FieldLabel>
              <Input id="email" aria-invalid={fieldState.invalid} />
              <FieldError errors={[fieldState.error]} />
            </Field>
          );
        }`,
        "advisory"
      );

      await expectStatus(
        `${fieldImports}
        export function Contact({ fieldState }) {
          return (
            <Field data-invalid={fieldState.invalid}>
              <FieldLabel htmlFor="email">Email</FieldLabel>
              <Input id="email" aria-invalid={fieldState.invalid} aria-describedby="email-error" />
              <FieldError id="email-error" errors={[fieldState.error]} />
            </Field>
          );
        }`,
        "pass"
      );

      await expectStatus(
        `${fieldImports}
        export function Contact({ fieldState }) {
          return (
            <Field>
              <Input id="email" aria-invalid={fieldState.invalid} aria-describedby="missing-error" />
              <FieldError errors={[fieldState.error]} />
            </Field>
          );
        }`,
        "fail"
      );

      await expectStatus(
        `${fieldImports}
        export function Contact({ fieldState }) {
          return (
            <Field>
              <FieldLabel htmlFor="email">Email</FieldLabel>
              <Input id="email" aria-invalid={fieldState.invalid} />
            </Field>
          );
        }`,
        "fail"
      );

      await expectStatus(
        `${fieldImports}
        export function Contact({ fieldState, nameState }) {
          return (
            <Field>
              <Input id="email" aria-invalid={fieldState.invalid} />
              <Field>
                <Input id="name" aria-invalid={nameState.invalid} aria-describedby="name-error" />
                <FieldError id="name-error" errors={[nameState.error]} />
              </Field>
            </Field>
          );
        }`,
        "fail"
      );

      await expectStatus(
        `${formImports}
        export function Contact({ fieldState, field }) {
          return (
            <FormItem>
              <FormLabel>Email</FormLabel>
              <FormControl>
                <Input aria-invalid={!!fieldState.error} {...field} />
              </FormControl>
              <FormMessage />
            </FormItem>
          );
        }`,
        "pass"
      );

      // The Slot's aria-describedby only resolves when a FormMessage renders.
      await expectStatus(
        `${formImports}
        export function Contact({ fieldState, field }) {
          return (
            <FormItem>
              <FormLabel>Email</FormLabel>
              <FormControl>
                <Input aria-invalid={!!fieldState.error} {...field} />
              </FormControl>
            </FormItem>
          );
        }`,
        "fail"
      );

      await expectStatus(
        `${formImports}
        export function Contact({ fieldState }) {
          return (
            <FormControl>
              <Input aria-invalid={!!fieldState.error} />
            </FormControl>
          );
        }`,
        "fail"
      );

      // A control rendered from a render prop is not the Slot's direct child.
      await expectStatus(
        `${formImports}
        import { Controller } from "react-hook-form";
        export function Contact({ fieldState }) {
          return (
            <FormItem>
              <FormControl>
                <Controller render={() => <Input aria-invalid={!!fieldState.error} />} />
              </FormControl>
              <FormMessage />
            </FormItem>
          );
        }`,
        "advisory"
      );

      await expectStatus(
        `${formImports}
        export function Contact({ fieldState }) {
          return (
            <FormItem>
              <FormControl>
                <div>
                  <Input aria-invalid={!!fieldState.error} />
                </div>
              </FormControl>
            </FormItem>
          );
        }`,
        "fail"
      );

      await expectStatus(
        `${formImports}
        export function Contact({ fieldState }) {
          return (
            <FormItem>
              <Input aria-invalid={!!fieldState.error} />
              <FormMessage />
            </FormItem>
          );
        }`,
        "advisory"
      );

      // Only the project's shadcn primitives are trusted; a same-named local
      // wrapper is not (see #46).
      await expectStatus(
        `
        import { FormControl } from "@/components/my-form";
        export function Contact({ fieldState }) {
          return (
            <FormControl>
              <input aria-invalid={!!fieldState.error} />
            </FormControl>
          );
        }`,
        "fail"
      );
    } finally {
      await fixture.cleanup();
    }
  });

  it("requires grouped controls to have a legend or group name", async () => {
    const fixture = await createRuleFixture();

    try {
      await fixture.write(
        "src/preferences.tsx",
        'export function Preferences() { return <fieldset><input type="checkbox" /></fieldset>; }'
      );
      expect(
        (await runRule(fixture.rootDir, groupedControlsHaveLegendRule)).status
      ).toBe("fail");

      await fixture.write(
        "src/preferences.tsx",
        'export function Preferences() { return <fieldset aria-label=""><input type="checkbox" /></fieldset>; }'
      );
      expect(
        (await runRule(fixture.rootDir, groupedControlsHaveLegendRule)).status
      ).toBe("fail");

      await fixture.write(
        "src/preferences.tsx",
        'export function Preferences() { return <fieldset><legend>Notifications</legend><input type="checkbox" /></fieldset>; }'
      );
      expect(
        (await runRule(fixture.rootDir, groupedControlsHaveLegendRule)).status
      ).toBe("pass");
    } finally {
      await fixture.cleanup();
    }
  });

  it("requires buttons inside forms to declare their type", async () => {
    const fixture = await createRuleFixture();

    try {
      await fixture.write(
        "src/contact.tsx",
        "export function Contact() { return <form><Button>Save</Button></form>; }"
      );
      expect(
        (await runRule(fixture.rootDir, formButtonsHaveExplicitTypeRule)).status
      ).toBe("fail");

      await fixture.write(
        "src/contact.tsx",
        'export function Contact() { return <form><Button type="submit">Save</Button></form>; }'
      );
      expect(
        (await runRule(fixture.rootDir, formButtonsHaveExplicitTypeRule)).status
      ).toBe("pass");
    } finally {
      await fixture.cleanup();
    }
  });

  it("validates both branches of a conditional button type", async () => {
    const fixture = await createRuleFixture();

    try {
      await fixture.write(
        "src/contact.tsx",
        'export function Contact({ isPrimary }) { return <form><button type={isPrimary ? "submit" : "button"}>Save</button></form>; }'
      );
      expect(
        (await runRule(fixture.rootDir, formButtonsHaveExplicitTypeRule)).status
      ).toBe("pass");

      await fixture.write(
        "src/contact.tsx",
        'export function Contact({ isPrimary }) { return <form><Button type={(isPrimary ? "submit" : "reset") as const}>Save</Button></form>; }'
      );
      expect(
        (await runRule(fixture.rootDir, formButtonsHaveExplicitTypeRule)).status
      ).toBe("pass");

      await fixture.write(
        "src/contact.tsx",
        'export function Contact({ isPrimary }) { return <form><button type={isPrimary ? "submit" : undefined}>Save</button></form>; }'
      );
      expect(
        (await runRule(fixture.rootDir, formButtonsHaveExplicitTypeRule)).status
      ).toBe("fail");

      await fixture.write(
        "src/contact.tsx",
        'export function Contact({ isPrimary }) { return <form><button type={isPrimary ? "submit" : "link"}>Save</button></form>; }'
      );
      expect(
        (await runRule(fixture.rootDir, formButtonsHaveExplicitTypeRule)).status
      ).toBe("fail");
    } finally {
      await fixture.cleanup();
    }
  });

  it("treats an unresolvable button type as advisory", async () => {
    const fixture = await createRuleFixture();

    try {
      await fixture.write(
        "src/contact.tsx",
        "export function Contact({ buttonType }) { return <form><button type={buttonType}>Save</button></form>; }"
      );
      const finding = await runRule(
        fixture.rootDir,
        formButtonsHaveExplicitTypeRule
      );
      expect(finding.status).toBe("advisory");
      expect(finding.evidence[0]?.line).toBe(1);

      await fixture.write(
        "src/contact.tsx",
        "export function Contact({ buttonType }) { return <form><button type={buttonType}>Save</button><button>Cancel</button></form>; }"
      );
      expect(
        (await runRule(fixture.rootDir, formButtonsHaveExplicitTypeRule)).status
      ).toBe("fail");

      await fixture.write(
        "src/contact.tsx",
        'export function Contact({ isPrimary, buttonType }) { return <form><button type={isPrimary ? "submit" : buttonType}>Save</button></form>; }'
      );
      expect(
        (await runRule(fixture.rootDir, formButtonsHaveExplicitTypeRule)).status
      ).toBe("advisory");
    } finally {
      await fixture.cleanup();
    }
  });

  it("requires personal-data fields to declare autocomplete purposes", async () => {
    const fixture = await createRuleFixture();

    try {
      await fixture.write(
        "src/profile.tsx",
        'export function Profile() { return <Input name="email" />; }'
      );
      expect(
        (await runRule(fixture.rootDir, personalDataAutocompletePresentRule))
          .status
      ).toBe("fail");

      await fixture.write(
        "src/profile.tsx",
        'export function Profile() { return <Input name="email" autoComplete="name" />; }'
      );
      expect(
        (await runRule(fixture.rootDir, personalDataAutocompletePresentRule))
          .status
      ).toBe("fail");

      await fixture.write(
        "src/profile.tsx",
        'export function Profile() { return <Input name="email" autoComplete="email" />; }'
      );
      expect(
        (await runRule(fixture.rootDir, personalDataAutocompletePresentRule))
          .status
      ).toBe("pass");

      await fixture.write(
        "src/profile.tsx",
        'export function Profile() { return <Input name="currentPassword" />; }'
      );
      expect(
        (await runRule(fixture.rootDir, personalDataAutocompletePresentRule))
          .status
      ).toBe("fail");

      await fixture.write(
        "src/profile.tsx",
        'export function Profile() { return <Input name="currentPassword" autoComplete="current-password" />; }'
      );
      expect(
        (await runRule(fixture.rootDir, personalDataAutocompletePresentRule))
          .status
      ).toBe("pass");
    } finally {
      await fixture.cleanup();
    }
  });

  // Issue #99: tel/phone/cc must match whole name tokens, and a password
  // input must expect a password purpose whatever its name contains.
  it("matches tel, phone, and cc as whole field-name tokens", async () => {
    const fixture = await createRuleFixture();
    const expectStatus = async (input: string, status: string) => {
      await fixture.write(
        "src/profile.tsx",
        `export function Profile() { return ${input}; }`
      );
      expect(
        (await runRule(fixture.rootDir, personalDataAutocompletePresentRule))
          .status,
        input
      ).toBe(status);
    };

    try {
      await expectStatus(
        '<Input type="password" name="telegramBotToken" autoComplete="current-password" />',
        "pass"
      );
      await expectStatus(
        '<Input type="password" name="telegramBotToken" autoComplete="tel" />',
        "fail"
      );
      await expectStatus(
        '<Input type="password" name="phonePin" autoComplete="new-password" />',
        "pass"
      );
      await expectStatus(
        '<Input name="hotelAddress" autoComplete="street-address" />',
        "pass"
      );
      await expectStatus(
        '<Input name="intelContactName" autoComplete="name" />',
        "pass"
      );
      await expectStatus(
        '<Input name="accountFullName" autoComplete="name" />',
        "pass"
      );
      await expectStatus(
        '<Input name="successContactName" autoComplete="name" />',
        "pass"
      );
      await expectStatus('<Input name="accentPhone" />', "fail");
      await expectStatus(
        '<Input name="accentPhone" autoComplete="tel" />',
        "pass"
      );
      await expectStatus(
        '<Input name="tel_number" autoComplete="tel-national" />',
        "pass"
      );
      await expectStatus('<Input name="ccNumber" />', "fail");
      await expectStatus(
        '<Input name="cc-number" autoComplete="cc-number" />',
        "pass"
      );
      await expectStatus(
        '<Input name="creditCardNumber" autoComplete="cc-number" />',
        "pass"
      );
    } finally {
      await fixture.cleanup();
    }
  });

  it("does not treat product or project names as personal data", async () => {
    const fixture = await createRuleFixture();

    try {
      await fixture.write(
        "src/catalog.tsx",
        `
          export function Catalog() {
            return <><Input id="name" defaultValue="Gamer Gear" /><Input name="projectName" /></>;
          }
        `
      );
      expect(
        (await runRule(fixture.rootDir, personalDataAutocompletePresentRule))
          .status
      ).toBe("not-applicable");

      await fixture.write(
        "src/profile.tsx",
        'export function Profile() { return <Input name="name" />; }'
      );
      expect(
        (await runRule(fixture.rootDir, personalDataAutocompletePresentRule))
          .status
      ).toBe("fail");
    } finally {
      await fixture.cleanup();
    }
  });

  it("does not classify server error collection or HTML strings as form UI", async () => {
    const fixture = await createRuleFixture();

    try {
      await fixture.write(
        "lib/export.tsx",
        `export function exportDocument() {
          const errors = [];
          errors.push("An image failed");
          const html = '<form><input name="email" /></form>';
          return { html, errors };
        }
        export function Unrelated() {
          return <form><input required /></form>;
        }`
      );
      expect(
        (await runRule(fixture.rootDir, fieldErrorsRenderedRule)).status
      ).toBe("not-applicable");

      await fixture.write(
        "src/contact.tsx",
        `export function Contact() {
          const errors = validate();
          const invalid = errors.email;
          return <form><input name="email" aria-invalid={Boolean(invalid)} /></form>;
        }`
      );
      expect(
        (await runRule(fixture.rootDir, fieldErrorsRenderedRule)).status
      ).toBe("fail");

      await fixture.write(
        "src/contact.tsx",
        `export function Contact() {
          const errors = validate();
          return (
            <form>
              <input name="email" />
              {errors.email && <FieldError>{errors.email}</FieldError>}
            </form>
          );
        }`
      );
      expect(
        (await runRule(fixture.rootDir, fieldErrorsRenderedRule)).status
      ).toBe("pass");
    } finally {
      await fixture.cleanup();
    }
  });

  it("does not let a module-level error collection borrow unrelated JSX", async () => {
    const fixture = await createRuleFixture();

    try {
      await fixture.write(
        "lib/export.tsx",
        `const errors = [];
        errors.push("Export failed");
        export function Unrelated() {
          return <div />;
        }`
      );
      expect(
        (await runRule(fixture.rootDir, fieldErrorsRenderedRule)).status
      ).toBe("not-applicable");
    } finally {
      await fixture.cleanup();
    }
  });

  it("reports useActionState forms rendered without JSX", async () => {
    const fixture = await createRuleFixture();

    try {
      await fixture.write(
        "src/contact.tsx",
        `import { createElement, useActionState } from "react";
        export function Contact() {
          const [state, action] = useActionState(save, null);
          const invalid = state.errors.email;
          return createElement(
            "form",
            { action },
            createElement("input", {
              name: "email",
              "aria-invalid": Boolean(invalid),
            })
          );
        }`
      );
      expect(
        (await runRule(fixture.rootDir, fieldErrorsRenderedRule)).status
      ).toBe("fail");
    } finally {
      await fixture.cleanup();
    }
  });
});
