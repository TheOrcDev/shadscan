import { accessibilityRules } from "./accessibility";
import { alertAnatomyRule } from "./alert-anatomy";
import { animationsRespectReducedMotionRule } from "./animations-respect-reduced-motion";
import { asyncActionPendingStateRule } from "./async-action-pending-state";
import { buttonGroupHoldsOnlyButtonsRule } from "./button-group-holds-only-buttons";
import { buttonIconsHaveDataIconRule } from "./button-icons-have-data-icon";
import { cmdkItemStateVariantsUseValuesRule } from "./cmdk-item-state-variants-use-values";
import { colorContrastPassesRule } from "./color-contrast-passes";
import { commandMenuHotkeyPresentRule } from "./command-menu-hotkey-present";
import { commandMenuPresentRule } from "./command-menu-present";
import { componentsAliasesResolveRule } from "./components-aliases-resolve";
import { customControlsHaveLabelsRule } from "./custom-controls-have-labels";
import { destructiveActionsConfirmedRule } from "./destructive-actions-confirmed";
import { dialogFocusTrapWorksRule } from "./dialog-focus-trap-works";
import { emptyStatePresentRule } from "./empty-state-present";
import { errorStateRetryPresentRule } from "./error-state-retry-present";
import { fieldErrorsRenderedRule } from "./field-errors-rendered";
import { focusVisibleNotSuppressedRule } from "./focus-visible-not-suppressed";
import { formButtonsHaveExplicitTypeRule } from "./form-buttons-have-explicit-type";
import { globalHotkeysAreSafeRule } from "./global-hotkeys-are-safe";
import { groupedControlsHaveLegendRule } from "./grouped-controls-have-legend";
import { headingStructureSaneRule } from "./heading-structure-sane";
import { highConfidenceRules } from "./high-confidence";
import { htmlLangPresentRule } from "./html-lang-present";
import { iframesHaveTitleRule } from "./iframes-have-title";
import { imagesHaveAltRule } from "./images-have-alt";
import { inputGroupCompositionRule } from "./input-group-composition";
import { invalidFieldsAssociatedWithErrorsRule } from "./invalid-fields-associated-with-errors";
import { itemsBelongToGroupsRule } from "./items-belong-to-groups";
import { keyboardNavigationWorksRule } from "./keyboard-navigation-works";
import { linksHaveAccessibleNamesRule } from "./links-have-accessible-names";
import { metadataTitleDescriptionCompleteRule } from "./metadata-title-description-complete";
import { mobileNavPresentRule } from "./mobile-nav-present";
import { mobileOverflowAbsentRule } from "./mobile-overflow-absent";
import { navLandmarksHaveNamesRule } from "./nav-landmarks-have-names";
import { noNestedInteractiveControlsRule } from "./no-nested-interactive-controls";
import { noPositiveTabindexRule } from "./no-positive-tabindex";
import { noStarterCopyRule } from "./no-starter-copy";
import { notFoundRecoveryPresentRule } from "./not-found-recovery-present";
import { personalDataAutocompletePresentRule } from "./personal-data-autocomplete-present";
import { pointerTargetSizePassesRule } from "./pointer-target-size-passes";
import { publicAppSeoFilesPresentRule } from "./public-app-seo-files-present";
import { questionnaireItemCompositionRule } from "./questionnaire-item-composition";
import { responsiveShellPresentRule } from "./responsive-shell-present";
import { routeLoadingBoundaryPresentRule } from "./route-loading-boundary-present";
import { socialPreviewPresentRule } from "./social-preview-present";
import { statusMessagesAnnouncedRule } from "./status-messages-announced";
import { suspenseFallbackUsefulRule } from "./suspense-fallback-useful";
import { themeHydrationSafeRule } from "./theme-hydration-safe";
import { themeProviderMountedInShellRule } from "./theme-provider-mounted-in-shell";
import { toastProviderMountedRule } from "./toast-provider-mounted";
import { uiSdkAgentContextPresentRule } from "./ui-sdk-agent-context-present";
import { uiSdkControlsArePartsRule } from "./ui-sdk-controls-are-parts";
import { uiSdkControlsNamedRule } from "./ui-sdk-controls-named";
import { uiSdkLabelsUnambiguousRule } from "./ui-sdk-labels-unambiguous";
import { uiSdkLayerCssImportedRule } from "./ui-sdk-layer-css-imported";
import { uiSdkLinksPressableRule } from "./ui-sdk-links-pressable";
import { uiSdkOverlaysAddressableRule } from "./ui-sdk-overlays-addressable";
import { uiSdkPackagesAlignedRule } from "./ui-sdk-packages-aligned";
import { uiSdkPublicEntriesOnlyRule } from "./ui-sdk-public-entries-only";
import { validationWiredToFormRule } from "./validation-wired-to-form";

const defaultRules = [
  // UI SDK rules lead their categories (they run only for UI SDK apps).
  uiSdkAgentContextPresentRule,
  uiSdkControlsNamedRule,
  uiSdkControlsArePartsRule,
  uiSdkLabelsUnambiguousRule,
  uiSdkOverlaysAddressableRule,
  uiSdkLinksPressableRule,
  uiSdkPackagesAlignedRule,
  uiSdkPublicEntriesOnlyRule,
  uiSdkLayerCssImportedRule,
  ...highConfidenceRules,
  componentsAliasesResolveRule,
  themeProviderMountedInShellRule,
  themeHydrationSafeRule,
  htmlLangPresentRule,
  metadataTitleDescriptionCompleteRule,
  socialPreviewPresentRule,
  noStarterCopyRule,
  commandMenuPresentRule,
  commandMenuHotkeyPresentRule,
  cmdkItemStateVariantsUseValuesRule,
  globalHotkeysAreSafeRule,
  mobileNavPresentRule,
  focusVisibleNotSuppressedRule,
  routeLoadingBoundaryPresentRule,
  suspenseFallbackUsefulRule,
  emptyStatePresentRule,
  errorStateRetryPresentRule,
  notFoundRecoveryPresentRule,
  asyncActionPendingStateRule,
  toastProviderMountedRule,
  imagesHaveAltRule,
  linksHaveAccessibleNamesRule,
  customControlsHaveLabelsRule,
  noPositiveTabindexRule,
  iframesHaveTitleRule,
  navLandmarksHaveNamesRule,
  noNestedInteractiveControlsRule,
  statusMessagesAnnouncedRule,
  validationWiredToFormRule,
  fieldErrorsRenderedRule,
  invalidFieldsAssociatedWithErrorsRule,
  groupedControlsHaveLegendRule,
  formButtonsHaveExplicitTypeRule,
  personalDataAutocompletePresentRule,
  headingStructureSaneRule,
  buttonGroupHoldsOnlyButtonsRule,
  buttonIconsHaveDataIconRule,
  itemsBelongToGroupsRule,
  inputGroupCompositionRule,
  alertAnatomyRule,
  responsiveShellPresentRule,
  destructiveActionsConfirmedRule,
  animationsRespectReducedMotionRule,
  publicAppSeoFilesPresentRule,
  questionnaireItemCompositionRule,
  dialogFocusTrapWorksRule,
  keyboardNavigationWorksRule,
  colorContrastPassesRule,
  pointerTargetSizePassesRule,
  mobileOverflowAbsentRule,
  ...accessibilityRules,
];

export { defaultRules };
