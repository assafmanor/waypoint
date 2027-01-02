import {
  BadRequestException,
  Body,
  Controller,
  HttpCode,
  Param,
  Post,
  UnsupportedMediaTypeException,
  UploadedFile,
  UseGuards,
  UseInterceptors,
} from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import { ApiBearerAuth, ApiConsumes, ApiOkResponse, ApiTags } from '@nestjs/swagger';
import {
  bookingImportInputSchema,
  bookingImportSchema,
  ERROR_CODE,
  MAX_DOCUMENT_SIZE_BYTES,
  type BookingImport,
  type BookingImportMimeType,
} from '@waypoint/shared';
import { createZodDto, ZodSerializerDto } from 'nestjs-zod';
import { CurrentUser } from '../auth/current-user.decorator';
import type { Principal } from '../auth/principal';
import { sniffImageMimeType } from '../common/image-sniff';
import { ZodValidationPipe } from '../common/zod-validation.pipe';
import { MembershipGuard } from '../trips/membership.guard';
import { BookingImportService } from './booking-import.service';

class BookingImportInputDto extends createZodDto(bookingImportInputSchema) {}
class BookingImportDto extends createZodDto(bookingImportSchema) {}

/** What the bytes are, whatever the client called them. */
const typeOf = (bytes: Buffer): BookingImportMimeType | null =>
  bytes.subarray(0, 1024).includes('%PDF-') ? 'application/pdf' : sniffImageMimeType(bytes);

@ApiTags('bookings')
@ApiBearerAuth()
@Controller('trips/:tripId/booking-imports')
@UseGuards(MembershipGuard)
export class BookingImportController {
  constructor(private readonly imports: BookingImportService) {}

  /** A 200 and not a 201: it creates nothing. */
  @Post()
  @HttpCode(200)
  @ApiConsumes('multipart/form-data')
  @ApiOkResponse({ type: BookingImportDto })
  @ZodSerializerDto(BookingImportDto)
  @UseInterceptors(FileInterceptor('file', { limits: { fileSize: MAX_DOCUMENT_SIZE_BYTES } }))
  read(
    @CurrentUser() user: Principal,
    @Param('tripId') tripId: string,
    @Body(new ZodValidationPipe(bookingImportInputSchema)) { text }: BookingImportInputDto,
    @UploadedFile() file: Express.Multer.File | undefined,
  ): Promise<BookingImport> {
    if (file) {
      const mimeType = typeOf(file.buffer);
      if (!mimeType) {
        throw new UnsupportedMediaTypeException({
          error: { code: ERROR_CODE.UNSUPPORTED_MEDIA_TYPE, message: 'Not a PDF or a picture' },
        });
      }
      const base64 = file.buffer.toString('base64');
      return this.imports.read(tripId, user.userId, { mimeType, base64 });
    }
    if (text) return this.imports.read(tripId, user.userId, { text });
    throw new BadRequestException({
      error: { code: ERROR_CODE.VALIDATION_ERROR, message: 'file or text is required' },
    });
  }
}
