// Wraps an async route handler so a rejected promise reaches Express's error handler.
import { NextFunction, Request, Response as ExpressResponse } from "express";

type AsyncHandler = (req: Request, res: ExpressResponse, next: NextFunction) => Promise<void>;

function asyncHandler(fn: AsyncHandler) {
  return (req: Request, res: ExpressResponse, next: NextFunction): void => {
    void fn(req, res, next).catch(next);
  };
}

export { type AsyncHandler, asyncHandler };
