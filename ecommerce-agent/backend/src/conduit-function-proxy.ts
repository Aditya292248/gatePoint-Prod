import { registerFunctionProxy } from "conduit/function/auto";
import { EcommerceService } from "./service.js";

registerFunctionProxy(EcommerceService, {
  namespace: "ecommerce.service",
  exclude: ["constructor", "ready"],
});
